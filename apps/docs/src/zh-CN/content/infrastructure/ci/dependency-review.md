---
docType: reference
owner: monorepo
---

# dependency-review.yml：PR 依赖增量检查

> **读这一页能回答**：dependency-review 在依赖安全里处于什么层；为什么它只跑 `pull_request`；`fail-on-severity: high` 到底会不会让检查变红；它和 `audit:check`、例外登记、OSV 扫描的边界在哪；红灯怎么处理。
> **权威边界**：工作流事实以 [`.github/workflows/dependency-review.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/dependency-review.yml) 为准；漏洞判定由钉主版本的 `actions/dependency-review-action@v5` 与 GitHub Dependency Graph / Advisory 数据决定；依赖安全规则以 [规则：三档处置、账本与门禁](/content/dependencies/security/policy) 为准。

## 定位与边界

`dependency-review.yml` 是依赖安全的 **G2 可选 GitHub 适配器**：在 PR 上比较依赖增量，给评审多一个信号。它**不是**本地优先路线的主闸：

- **G1 才是全量主闸**：`ci.yml` 的 `quality` job 里跑 `pnpm walnut audit:check`，对 `audit-baseline.json` 做「只减不增」的 `(GHSA, pkg)` 集合比较；它不依赖 GitHub 看板或该 workflow。
- **OSV 是每周第二审计源**：`osv-scanner.yml` 每周用 OSV.dev 复核根锁；它不在 PR 上跑。
- **dependency-review 只看 PR 增量**：PR 没有触及的存量依赖，不在它这次比较的判定面里；它不运行 `pnpm install`、不构建、不跑测试，也不读取 `dependency-exceptions.yaml`、`audit-baseline.json` 或 `osv-scanner.toml`。
- **离开 GitHub 不可用**：它依赖 GitHub Dependency Graph / Advisory 数据。不使用 GitHub 时本地 G1 与 `osv:scan` 仍独立工作；但若仍在 GitHub 上走 `pnpm release`，release CLI 的必需检查清单包含本 check，关闭或改名 workflow 前要同步调整清单与分支保护。完整适配器边界见 [可选适配器：GitHub](/content/dependencies/security/github-adapters)。

### “advisory” 与“会变红”、release 必需检查的关系

job 显示名是 `Dependency review (advisory)`，但三件事要分开看：

- **它会失败**：workflow 没有 `continue-on-error`、没有 `warn-only`，action 输入显式写了 `fail-on-severity: high`。命中 high 或 critical 的新增依赖会让这个 step 退出非零、job 变红。
- **release CLI 会等它**：`tooling/release/src/release/release-pr.ts` 的 `RELEASE_PR_REQUIRED_CHECKS` 清单包含 `Dependency review (advisory)`；`pnpm release` 在发版 PR 上等待清单里的 check，缺失或失败会进入 pending / failure 路径（等待上限默认 30 分钟，可由 `RELEASE_PR_WAIT_TIMEOUT_MS` 覆盖）。`required-check-names.test.ts` 解析真实 workflow 的 `jobs.*.name`，断言清单每一项都在真实 job 显示名中存在且恰好由一个 job 提供，并固定清单长度与 `ci.yml` / 本文件各自提供的项数；清单由 `ci.yml` 的 job 显示名与本文件的显示名共同组成。
- **GitHub 分支保护是否把它设为必需检查，需人工核对**：那是 GitHub 仓库设置，不在仓库文件里，测试无法验证。若分支保护也要求它，high / critical 红叉会阻塞合并；即使没有设为必需，release CLI 仍会等待它。不要把“advisory”读成“可以忽略这个 check”。

## 触发、权限与并发

| 项   | 行为                                                                                     |
| ---- | ---------------------------------------------------------------------------------------- |
| 触发 | 仅 `pull_request`，没有分支或路径过滤；不响应 push、tag、schedule、`workflow_dispatch`。 |
| 权限 | workflow 顶层 `contents: read`，没有 job 级覆盖；不申请写权限。                          |
| 密钥 | 不引用 secrets，无 job / step 级 env；PR 不因缺少 `ENV_KEYS` 而被显式跳过。              |
| 并发 | 未声明 `concurrency`：由 GitHub 默认调度；判定只读 PR diff，不写仓库或账本。             |

## 流程图

```mermaid
flowchart TB
  P["pull_request 事件"] --> C["actions/checkout@v7：读取仓库"]
  C --> A["actions/dependency-review-action@v5：比较 PR 依赖增量"]
  A --> D{"新增依赖是否达到 high 或 critical"}
  D -->|"是"| F["step 失败：job 变红"]
  D -->|"否"| OK["step 通过：job 变绿"]
  G["边界：G1 audit:check 在 ci.yml 的 quality 里独立运行"]
  O["边界：osv-scanner.yml 每周独立扫描"]
```

## job 与步骤

job id 为 `dependency-review`，显示名 `Dependency review (advisory)`，`runs-on: ubuntu-latest`，`timeout-minutes: 10`；没有 `needs`、job 级 `if`、services 或矩阵。步骤按顺序为：

1. **`actions/checkout@v7`**：默认浅克隆。
2. **`Dependency review`**：`uses: actions/dependency-review-action@v5`，`with` 只显式传入 `fail-on-severity: high`。

判定语义与边界：

- **阈值**：`high` 及以上（high / critical）的新增漏洞触发失败；低于 high 的严重级别不会越过这道阈值。严重级别来自 GitHub Advisory 数据，不由本仓重新评级。改动阈值属于策略变更，需要同步治理文档与分支保护预期。
- **其余输入走 action 默认值**：workflow 没有配置作用域、license、PR 评论、`warn-only` 等输入；这些行为由 `@v5` 的构建版本决定，升级主版本时要按 action 文档核对，不在本页固化默认值。
- **没有 `allow-ghsas` 白名单**：workflow 注释明确不再维护手写白名单——它与 `dependency-exceptions.yaml` 没有生成或锁步关系，容易漂移。需要接受例外时只在本地账本登记，不把 GHSA 清单搬进 workflow。由于 action 不读取本地账本，**已登记的本地例外不会自动让这个 check 变绿**。
- **不修改账本与告警**：它只读 PR 依赖 diff 并给出检查结果；不写 `dependency-exceptions.yaml`、`audit-baseline.json`、`osv-scanner.toml`，不 dismiss Dependabot alert，不改 `package.json` / 锁文件。

## 关键不变量与安全约束

- **只读、无密钥**：`contents: read`、不引用 secrets、不上传产物、不写 PR；不把它当作修复通道，也不要在里面引入需要写权限的步骤。
- **`pull_request` 而非 `pull_request_target`**：不获得可写 token 与 secrets 暴露面；PR 代码只被检出供 action 读取依赖信息。
- **阈值就写在输入里**：`fail-on-severity: high` 是该 check 变红的唯一显式判定输入；改名、加 `continue-on-error` 或改成 `warn-only` 都会改变门禁语义，属于策略变更。
- **例外只在本地账本**：不维护 `allow-ghsas`，不让平台白名单与 `dependency-exceptions.yaml` 形成两套真源；本地账本的变更按 [操作手册](/content/dependencies/security/runbook) 走三档处置并重跑 `pnpm walnut security:sync`。
- **不替代主闸**：依赖安全结论以 `pnpm walnut audit:check`（G1，PR 每次都跑）与本地 `pnpm audit` / `pnpm walnut osv:scan` 为准；本 check 的绿不能证明存量没有漏洞。
- **第三方 action 边界**：`actions/dependency-review-action@v5` 按主版本 tag 引用而非 commit SHA；升级主版本会改变判定行为，属于供应链变更，需评审并更新本页。
- **job 显示名是发版侧契约**：`tooling/release/src/release/release-pr.ts` 的 `RELEASE_PR_REQUIRED_CHECKS` 包含 `Dependency review (advisory)`；`required-check-names.test.ts` 解析真实 workflow 的 `jobs.*.name`，断言清单每一项都在真实 job 显示名中存在且恰好由一个 job 提供（`ci.yml` 的 job 显示名与本文件的显示名共同构成清单）。改 job `name` 时要同步 `release-pr.ts`、相关测试与 GitHub 分支保护的 required checks（平台侧设置需人工核对）。
- **平台前置**：依赖 GitHub Dependency Graph / Advisory 数据可用；平台数据不可用或读取失败时，不应把绿色或跳过读作“没有依赖风险”。

## 失败排查与重跑

| 现象                                 | 优先排查                                                                                                                                                                                                                                                                                                         |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Dependency review` step 红          | 看 step 日志中的新增 / 变更依赖、GHSA / CVE 与严重级别；确认是 PR 新引入的 high / critical，而不是存量告警。                                                                                                                                                                                                     |
| 想处理命中项                         | 按三档处置：升级（catalog）优先 → override 钉版 → 确认不可达才登记 `dependency-exceptions.yaml`（带 owner / review-by）。改账本后跑 `pnpm walnut security:sync`。不要加 `allow-ghsas`，也不要为了看板变绿删除例外或改阈值。                                                                                      |
| 已登记例外但该 check 仍红            | 预期边界：workflow 不读取本地例外账本，也没有 GHSA 白名单；例外登记不改变该 action 的判定。它是否阻塞合并取决于 GitHub 分支保护设置（仓库外，需人工核对）；release CLI 的必需检查清单仍包含它，发版路径会等待该 check。以本地 G1 与受信环境结论为准，不要用平台白名单或删除例外来“消红”。                        |
| 平台报依赖图 / 数据不可用            | 核对仓库 Dependency Graph 是否启用、GitHub 平台状态与 action 日志；不要把该结果当作“无漏洞”结论；平台故障可重跑 job。                                                                                                                                                                                            |
| fork PR 上该 check 的行为            | workflow 不消费 secrets；只要平台侧 action 与依赖图可用就会运行。若平台限制导致失败，按平台报错处理，不把它与缺少 `ENV_KEYS` 混淆。                                                                                                                                                                              |
| PR 没有触发它                        | 触发只有 `pull_request`；push / tag / 定时任务不会运行它；确认 workflow 未被禁用、PR 事件仍在。                                                                                                                                                                                                                  |
| 名字带 advisory 却阻断合并 / 发版    | 它没有 `continue-on-error`；若 GitHub 分支保护把它设为必需检查，high / critical 红叉就会阻塞合并。无论分支保护如何，release CLI 的 `RELEASE_PR_REQUIRED_CHECKS` 都包含该显示名，发版流程会等待 check；检查分支保护配置，而不是改 job 名字。                                                                      |
| 发版 PR 等待检查超时（默认 30 分钟） | 读 `pnpm release` 的等待日志，核对 workflow job `name`、`tooling/release/src/release/release-pr.ts` 的 `RELEASE_PR_REQUIRED_CHECKS` 与 `required-check-names.test.ts`；当前应统一为 `Dependency review (advisory)`。若 GitHub 分支保护仍登记旧显示名，仓库内测试看不到，需要在 GitHub 仓库设置里人工核对并同步。 |
| 需要重跑                             | 新 commit 会触发新 run；也可对失败 job 点 Re-run jobs。没有自定义缓存或并发组需要清理。                                                                                                                                                                                                                          |

## 证据与源码

- [`.github/workflows/dependency-review.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/dependency-review.yml) — 触发、权限、job、action 版本与 `fail-on-severity` 输入。
- [`.github/workflows/ci.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/ci.yml) — G1 `audit:check` 所在的 `quality` job。
- [`.github/workflows/osv-scanner.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/osv-scanner.yml) — 每周第二审计源，不在 PR 上跑。
- [`dependency-exceptions.yaml`](https://github.com/walnut-admin/walnut-admin/blob/main/dependency-exceptions.yaml) — 例外登记真源。
- [`tooling/scripts/src/ci/audit-gate.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/audit-gate.ts) — G1 的 `(GHSA, pkg)` 快照集合比较。
- [`tooling/scripts/src/ci/prepush.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/prepush.ts) — 本地 pre-push 的 `audit` 段。
- [`tooling/release/src/release/release-pr.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/release/src/release/release-pr.ts) — `RELEASE_PR_REQUIRED_CHECKS` 与发版 PR 的等待逻辑。
- [`tooling/release/src/release/__tests__/required-check-names.test.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/release/src/release/__tests__/required-check-names.test.ts) — 解析真实 workflow job 显示名的必需检查名机械守卫。
- [`tooling/release/src/release/__tests__/release-pr.test.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/release/src/release/__tests__/release-pr.test.ts) — 必需检查等待 / 失败 / 超时行为用例。
- [可选适配器：GitHub](/content/dependencies/security/github-adapters) — dependency-review、Renovate、Dependabot 的定位与操作边界。
- [规则：三档处置、账本与门禁](/content/dependencies/security/policy) — 三档判据、账本与主闸不变量。
- [操作手册：新增 / 升级依赖与告警处置](/content/dependencies/security/runbook) — 从告警到处置的步骤。

相关阅读：[CI 流程总览](/content/infrastructure/ci/) ｜ [osv-scanner.yml](/content/infrastructure/ci/osv-scanner) ｜ [ci.yml](/content/infrastructure/ci/ci) ｜ [依赖安全](/content/dependencies/security/) ｜ [CI/CD 与容器构建](/content/monorepo/ci-cd) ｜ [发布 & 发版指南](/content/monorepo/release)
