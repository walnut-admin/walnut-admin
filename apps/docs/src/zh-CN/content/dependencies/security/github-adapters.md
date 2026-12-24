---
docType: reference
owner: monorepo
---

# 可选适配器：GitHub 告警、PR 门禁与 Renovate

> **这一页回答什么**：GitHub 侧哪些功能可以配合依赖安全，哪些只是可选信号，以及它们和本地账本的边界。
> **读者**：启用 GitHub 告警看板 / PR 检查 / Renovate 的维护者，或要判断一条 GitHub 告警该怎么处理的人。
> **权威边界**：本地规则见 [规则：三档处置、账本与门禁](./policy)。GitHub 侧状态、告警数量和开关以平台实时读数为准；本页写适配器的定位与操作边界，不抄读数。

## 边界：可选、非权威、可整体关闭

- **核心不依赖 GitHub**：主线是 `pnpm audit` + 例外登记 / 审计快照 + `audit:check`，独立探测源是 `osv-scanner`。这些都不需要 GitHub 账号、API、Actions 或 PR。
- **GitHub 侧统一是适配器**：Dependabot alerts、auto-triage、dependency-review、Renovate、分支保护、在线对账都只是可选层。
- **适配器不改账本**：GitHub 告警上的 dismiss、auto-triage 自动关闭、Renovate 合并 PR，都不能改 `dependency-exceptions.yaml` 或 `audit-baseline.json`；本地门禁也不会因 GitHub 看板变绿而变绿。
- **不以 GitHub 告警总数对账**：Dependabot 按告警计、pnpm 按 advisory × 解析副本计，数量天然不同；只比 `(包, GHSA)` 集合。
- 本页只管依赖漏洞相关的适配器；CodeQL、secret scanning 等代码 / 密钥扫描不在本节范围。

## 当前策略

- **Dependabot security updates 关闭且不依赖**：它是平台自动改 manifest / 锁文件的路径，可能绕过 minimumReleaseAge、catalog 与 overrides 冻结等本地护栏。处置依赖漏洞走主操作入口 `pnpm walnut deps upgrade`，或人工 catalog / override 批次。
- **不把 Dependabot / Renovate 的 PR 当已验证的修复**：PR 仍要过本地 `deps verify`、相关构建 / 测试与仓库 CI；`security_updates` 即使被平台误开，也不作为修复入口。
- **auto-triage 规则是 best-effort，不是权威**：它只能在 GitHub 网页 UI 管理，没有 API / IaC 出口，仓库只保存生成的规则文本投影。规则负责在展示层承接已接受告警；规则缺失、漂移或误删都不改变本地账本与 G1 的判定。
- **dependency-review 是 PR 增量信号**：工作流用 `fail-on-severity: high` 对新增依赖做检查，只看增量，不接受「存量也有」作为理由；它只作 advisory、不作为必需检查，也不是替代 `audit:check` 的主闸。
- **Renovate 是保守的可选 PR 入口**：配置真源是 `.github/renovate.json`；不开 automerge，冻结 pnpm overrides 与 TypeScript 相关规则，具体规则读配置文件与 CI 输出。

## 适配器一览

| 适配器                        | 作用                                           | 权威性 / 关闭后的影响                                                                     |
| ----------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Dependabot alerts             | 上游 advisory 的告警看板，给人看全量           | 可选视图；不认本地例外登记；关闭后不丢本地账本                                            |
| Dependabot auto-triage rules  | 按 GHSA 在平台侧自动 dismiss                   | 仅 UI 维护、best-effort；不能替代例外登记或锁步检查                                       |
| dependency-review             | PR 的依赖增量检查（`fail-on-severity: high`）  | 可选检查；PR 增量信号，不是 G1；不用 GitHub 就不能跑                                      |
| Renovate                      | 安全 PR、周度 lockfile 维护、非 major 分组升级 | 可选自动化；不改 overrides；验收仍走本地门禁                                              |
| 分支保护                      | 在 `main` 上要求指定检查通过                   | 可选；改 CI job 名必须同步，否则必需检查对不上会卡 PR                                     |
| `security:reconcile` 在线模式 | 只读对账 GitHub 告警与规则                     | 可选；不写 GitHub、不执行 dismiss                                                         |
| GitHub reachability analysis  | 平台提供的可达性提示                           | 需 GitHub Enterprise Cloud；个人 / 免费账号不可用；只作排序参考，不自动关闭告警或删除登记 |

## 使用适配器时的操作边界

### auto-triage 规则与投影

- 规则内容来自仓库里的生成投影 `tooling/scripts/src/ci/dependabot-triage-rule.txt`；用 `pnpm walnut security:reconcile --emit-triage-rule` 离线生成，不触网。核心 `security:sync` 只重建 `osv-scanner.toml`，不生成 triage 规则文本。
- 创建 / 修改 / 删除规则只能在 GitHub 网页的 Dependabot alert rules 完成；平台没有可用的 API / IaC 管理路径，工具也不会自动修改规则。
- 例外登记是规则投影的真源；规则只按登记覆盖的 GHSA 聚合，快照残余应保持 open。快照里的真实欠账不能被自动 dismiss。
- 编辑规则不保证重新评估已有告警；改规则后按对账输出核对。规则与登记不一致属于展示层漂移，修投影与规则即可，不改账本。
- 不要为了让看板全绿而删例外登记、加 auto-triage 规则或关闭 `audit:check`。

### 在线对账与 dismiss

`pnpm walnut security:reconcile` 的在线模式只读：拉取 Dependabot alerts 并按集合与本地账本比较，不执行写操作。不使用 GitHub 时不必运行它。

- **拉取**：`GET /repos/{owner}/{repo}/dependabot/alerts?state=open&per_page=100`；用响应 `Link` 头的 `rel="next"` 游标翻页（该端点不接受 `page` 参数，会返回 400）。
- **认证**：告警端点要求 `security_events` 或 repo admin；本地优先用 `git credential fill` 的 PAT，或设置 `GITHUB_TOKEN` / `GH_TOKEN`。缺凭据时只跳过在线对账，不影响本地门禁。
- **可 dismiss 的范围**：只有 GHSA 命中 `dependency-exceptions.yaml` 例外登记的告警。命中审计快照的真实欠账保持 open，按快照 reason 推进。
- **理由映射**：判据 ③（装了不加载）→ `not_used`；判据 ①②（仅 docs 站 / 仅构建期）→ `tolerable_risk`。
- **必须写指针**：`dismissed_comment` 指向 `dependency-exceptions.yaml` 分组或处置记录；不许只写 `accepted` 或「已接受」。
- **权限与风险**：dismiss 需要 `security_events` 权限；批量前先用一条验证 PATCH 权限。dismiss 不等于修复，告警可被 reopen；它也不改本地账本，季度对账仍按集合核对。

### dependency-review 与 Renovate

- **dependency-review**：工作流是 `.github/workflows/dependency-review.yml`，只比对 PR 的依赖 diff，`fail-on-severity: high`。不使用 GitHub 时关闭该 workflow 即可；本地 G1 仍然对所有改动生效。不使用手写 `allow-ghsas` 白名单；有例外只在 `dependency-exceptions.yaml` 登记。
- **Renovate**：GitHub App 托管，配置文件是 `.github/renovate.json`。保持 `overrides` 冻结、不开 automerge；它提的 PR 走仓库 CI 与 `deps verify`。不需要 Renovate 时至多关闭 App / 配置，核心流程不变。

## 时点证据

- [GitHub 安全基线首轮启用报告](/content/reports/github-security-baseline-2026-12-24)：记录 `gh secure` 启用动作、平台读数与未验边界，也记录了把 Dependabot security updates 打开的偏离。它是 as-of 报告，不是当前开关读数；当前策略以本页「当前策略」为准。
- [依赖安全治理调研](/content/industry-research/dependency-security-governance-research)：平台机制与根因杠杆的外部调研，冻结阅读，不作现状。

## 相关

[依赖安全总览](./) ｜ [规则页](./policy) ｜ [操作手册](./runbook) ｜ [工具与命令参考](./commands)
