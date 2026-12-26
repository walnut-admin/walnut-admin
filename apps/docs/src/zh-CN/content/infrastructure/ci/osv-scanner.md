---
docType: reference
owner: monorepo
---

# osv-scanner.yml：每周跨源漏洞扫描

> **读这一页能回答**：OSV 扫描补的是哪一面；为什么它不在 PR 上跑；调用方 workflow 传了哪些参数与权限；`osv-scanner.toml` 的投影、到期复红和本地命令怎么对应；告警或红灯怎么处理。
> **权威边界**：调用方事实以 [`.github/workflows/osv-scanner.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/osv-scanner.yml) 为准；被调用的 reusable workflow 由 `google/osv-scanner-action` 的钉版 tag 定义；配置投影与本地入口以 `tooling/scripts/src/ci/security-policy.ts`、`security-sync.ts`、`osv-scan.ts` 为准；依赖安全规则见 [规则：三档处置、账本与门禁](/content/dependencies/security/policy)。

## 定位与边界

OSV Scanner 是 `pnpm audit` 之外的**第二审计源**：`pnpm audit` 查 npm registry 的 GHSA 数据，osv-scanner 查 OSV.dev 公共库，带 CVE / GHSA 别名与跨生态数据；两者独立，互相校验。它不是 `audit:check` 的替代品，OSV 也没有「只减不增」的快照棘轮——接受项靠根目录 `osv-scanner.toml` 的 `[[IgnoredVulns]]` 投影，并带到期日。

触发面只有每周定时与手动 dispatch，**不进 PR**：

- PR 增量由 [dependency-review.yml](/content/infrastructure/ci/dependency-review) 给出信号；PR 全量主闸是 [ci.yml](/content/infrastructure/ci/ci) 的 `quality` 里那条 `pnpm walnut audit:check`。
- weekly 负责跨源复核，并让 `osv-scanner.toml` 条目的 `effectiveUntil` 到期后复红，触发季度复核。
- GitHub 的 weekly workflow 是可选定时触发器；本地或任意 CI 可以跑同一个 `pnpm walnut osv:scan` 入口。
- 配置投影的真源是 `dependency-exceptions.yaml` 与 `tooling/scripts/src/ci/audit-baseline.json`，不是 `osv-scanner.toml` 本身。

## 触发、权限与并发

| 项                  | 行为                                                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schedule`          | cron `23 5 * * 1`：每周一 05:23 UTC 触发；避开整点高峰，并留出工作日开始前的人工处置窗口。                                                                    |
| `workflow_dispatch` | 手动触发，没有自定义 inputs。                                                                                                                                 |
| 权限                | 顶层 `actions: read`、`contents: read`、`security-events: write`；没有 job 级覆盖，不引用 secrets，无 env。只读代码与 action 元数据，写权限用于扫描结果上报。 |
| 并发                | 未声明 `concurrency`：由 GitHub 默认调度；每周定时与手动 dispatch 可以重叠，扫描本身只读。                                                                    |

没有 `pull_request`、`push`、tag 或 `workflow_call` 触发。

## 流程图

```mermaid
flowchart TB
  S1["schedule：每周一 05:23 UTC"] --> J
  S2["workflow_dispatch"] --> J
  J["job scan：调用 google/osv-scanner-action 可复用工作流 v2.8.0"] --> SCAN["osv-scanner scan source：显式配置与根锁文件"]
  SCAN --> DB["查询 OSV.dev 公共漏洞库"]
  DB --> D{"是否存在投影未覆盖的漏洞"}
  D -->|"是：fail-on-vuln true"| F["job 失败：按三档处置"]
  D -->|"否"| OK["job 通过"]
  L1["dependency-exceptions.yaml 例外登记"] --> GEN["pnpm walnut security:sync"]
  L2["audit-baseline.json 已知残余"] --> GEN
  GEN --> TOML["osv-scanner.toml 投影：IgnoredVulns 与 PackageOverrides"]
  TOML --> SCAN
  EXP["effectiveUntil 到期"] -->|"忽略失效，重新命中"| D
```

## job：scan

job id 为 `scan`，显示名 `OSV scan (weekly)`。它没有 `runs-on`、没有 `steps`、没有 `needs` 或 job 级 `if`，而是调用 reusable workflow：

- **复用官方 workflow**：`google/osv-scanner-action/.github/workflows/osv-scanner-reusable.yml@v2.8.0`。调用方只传 `scan-args` 与 `fail-on-vuln`；真正的检出、scanner 安装与运行、结果上报步骤都在被调用的 workflow 里，由该 tag 定义。升级时 workflow 的 tag、`tooling/scripts/src/ci/osv-scan.ts` 的 `OSV_SCANNER_VERSION` 与相关文档一起改；workflow 注释称其内部 scanner action 与 Docker 镜像同样钉 `v2.8.0`。
- **`scan-args`**：`--config=osv-scanner.toml`、`-L`、`pnpm-lock.yaml`。配置显式传入，不依赖 osv 的目录发现规则；`-L` 只扫根锁，不用 `-r ./` 递归。
- **`fail-on-vuln: true`**：未被投影忽略的漏洞必须判红。weekly 的含义是跨源复核，不是只报告。
- **权限与结果**：`security-events: write` 用于被调用 workflow 上报扫描结果（code scanning / SARIF）；`actions: read` 与 `contents: read` 满足读取 action 与仓库内容。调用方不 checkout、不 install、不执行仓库脚本，也没有 secrets。

### 与本地入口的共同口径

`pnpm walnut osv:scan`（`tooling/scripts/src/ci/osv-scan.ts`）不是这个 workflow 的执行路径，但共用同一套判据：

- 扫描 argv 固定为 `scan source -L pnpm-lock.yaml --config osv-scanner.toml`；`osv-scan.test.ts` 钉住「只扫根锁 + 显式 `--config`，不含 `-r`」。
- 钉住的 scanner 版本常量是 `v2.8.0`，与 workflow 的 tag 同值；安装指引同样指向该版本。workflow 的 tag 与本地常量靠注释约定同改，升级时需同时修改 workflow 的 tag 与 `OSV_SCANNER_VERSION`。
- 缺 `osv-scanner.toml` 会报前置条件错误，提示先跑 `pnpm walnut security:sync`；缺二进制时本地按可用性抛 `SkippedError`（退出码 3），而 `GITHUB_ACTIONS=true` 的环境抛 `PreconditionError`（退出码 2，不把 SKIP 当通过）。
- scanner 退出码 0 = 没有未覆盖漏洞；退出码 1 = 有未覆盖漏洞，抛 `ViolationError`；其它退出码 = 扫描没有完成（先看 stderr，常见是到 OSV.dev 的网络问题），不是“没问题”。

## 投影：账本、生成与到期

### 真源与投影

| 文件                                         | 角色                         | 约束                                                                         |
| -------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------- |
| `dependency-exceptions.yaml`                 | 例外登记真源                 | 每项有判据、owner、review-by；只登记确认不可达的例外，不承接真实可达的欠账。 |
| `tooling/scripts/src/ci/audit-baseline.json` | `audit:check` 的已知残余快照 | 真实可达但暂未修复的项；投影里的 reason 明确它「不属于接受登记」。           |
| `osv-scanner.toml`                           | OSV 配置投影（生成物）       | 由 `pnpm walnut security:sync` 机械生成，**不要手改**。                      |

`pnpm walnut security:sync` 是投影的唯一写入入口（`security-sync.ts` 调用 `security-policy.ts` 的 `buildOsvConfig`）：离线、不读 token、不发起网络请求，只写 `osv-scanner.toml`；不接受参数，也不提供 `--check`——残余条目的 `effectiveUntil` 从生成日推导，跨日重建会让日期整体漂移。兼容别名 `pnpm walnut security:reconcile --emit-osv-config` 委托到同一个生成器。

### 投影内容与到期语义

- **`[[IgnoredVulns]]`**：来自例外登记与 audit 快照的 GHSA，去重、按 id 升序；每条带 `id`、`reason`、`effectiveUntil`。例外条目取所属分组的 `review-by`；快照残余取「生成日 + 90 天」。reason 必须指向真源，快照条目不得被写成接受登记。
- **`[[PackageOverrides]]`**：OSV 专属的数据质量例外，作用域精确到包版本；它只对 OSV 成立，不是接受登记，也不进例外账本。当前针对 `vue-i18n` 某精确版本（GHSA-mp7h-j8pr-w35w）的条目是 OSV 数据建模 artifact；升级或到期后重新评估，上游修正数据后删除。
- **到期复红**：`effectiveUntil` 过后忽略失效，osv-scanner 会重新报告该漏洞，weekly 因此变红。这是季度复核信号，不是漏配；续期必须先按判据复核该条仍然成立，再改真源并重跑 `pnpm walnut security:sync`，不能手改日期或把条目删掉换安静。
- **锁步测试**：`osv-config.test.ts` 校验投影的 id 集合等于例外登记 ∪ audit 快照、reason 与到期日口径、`PackageOverrides` 与常量一致；`security-sync.test.ts` 校验生成可逐字复现且离线；`osv-scan.test.ts` 校验本地入口的参数与版本指引。它们属于 `@walnut/scripts` 的 `pnpm test` 用例，改动受影响包时随 CI 的 affected 测试运行。

## 关键不变量与安全边界

- **未忽略即失败**：`fail-on-vuln: true` 且没有 `continue-on-error`；扫描失败、配置错误与真实漏洞都不能被读成通过。
- **仅根锁、显式配置**：`-L pnpm-lock.yaml` + `--config=osv-scanner.toml`，不递归、不依赖目录发现，避免扫描面漂移或漏读投影。
- **投影不是真源**：改账本后跑 `security:sync` 并提交新投影；不要手改 `osv-scanner.toml`、不要给 workflow 加手写忽略清单。到期日只能通过复核后重新生成续期。
- **例外边界严格区分**：不可达的接受项进 `dependency-exceptions.yaml`；真实可达的暂未修复项留在 `audit-baseline.json` 并保留在 `pnpm audit` 输出；OSV 数据 artifact 只走 `PackageOverrides` 精确版本。这些处置不互相替代。
- **最小权限**：调用方只申请 `actions: read`、`contents: read` 与 `security-events: write`；没有 secrets、没有 `contents: write`，不写账本或仓库。`security-events: write` 仅服务扫描结果上报。
- **不在 PR 上跑**：PR 依赖增量归 dependency-review，PR 全量主闸归 `audit:check`；weekly 的绿灯不代表 PR 新引入的漏洞已经过 OSV 检查。
- **供应链边界**：reusable workflow 以版本 tag `@v2.8.0` 引用，不是 commit SHA 锁定；升级需评审其行为变化，并同步本地 `OSV_SCANNER_VERSION`。安装本地 scanner 时优先官方 release 二进制并校验 `SHA256SUMS`，不使用社区 npm 包装。
- **无自定义并发组**：定时与手动 run 可能重叠；扫描只读，结果上报按 Actions 默认调度，不会修改仓库状态。

## 失败排查与重跑

| 现象                                 | 优先排查                                                                                                                                                                                                                                                    |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| weekly job 变红且列出漏洞            | 读日志 / code scanning 结果里的包、GHSA / CVE、严重级别与依赖路径；按三档处置：升级（catalog）→ override 钉版 → 确认不可达才登记 `dependency-exceptions.yaml`（带 owner / review-by）。真实可达但暂未修复的走 `pnpm walnut audit:baseline` 快照，不进例外。 |
| 处理完成后的验收                     | 改真源后跑 `pnpm walnut security:sync` 重建投影，再跑 `pnpm walnut osv:scan`（本地需钉版二进制）或手动 `workflow_dispatch` 复验；不要手改投影或新增白名单。                                                                                                 |
| 投影中已被忽略的条目突然复红         | 查对应 `effectiveUntil`：例外条目取分组 `review-by`，快照残余 / `PackageOverrides` 取生成日 + 90 天。到期按判据复核；仍成立则更新真源并重新生成，不成立则修复 / 清账。                                                                                      |
| `osv-scanner.toml` 与账本不一致      | 运行 `pnpm test` 的相关用例（`osv-config.test.ts`）或直接跑 `pnpm walnut security:sync`；真源改动未重新投影时测试会红。不要为了过测手改投影。                                                                                                               |
| 本地 `pnpm walnut osv:scan` 退出码 3 | 本机缺 `osv-scanner`（或在 PATH 上探测失败）；按提示安装钉版官方二进制并校验 `SHA256SUMS`。本地 SKIP 不是通过；CI 侧缺工具按失败处理。                                                                                                                      |
| scanner 退出码不是 0 / 1             | 扫描没有完成（常见是到 OSV.dev 的网络或速率问题）；看 stderr 后重跑，不要当作无漏洞。                                                                                                                                                                       |
| 配置里的 `PackageOverrides` 不再命中 | 依赖升级后精确版本作用域不再覆盖；重新按 `security-policy.ts` 的判据评估，不要把它扩大成 `[[IgnoredVulns]]` 接受项。                                                                                                                                        |
| 升级 scanner 后行为变化              | 核对 workflow tag 与 `OSV_SCANNER_VERSION` 是否同时更新；看新版本是否改配置 schema / 退出码；跑 `osv-scan.test.ts` 与 `osv-config.test.ts`。                                                                                                                |
| workflow 没有在 PR 上跑              | 预期：触发只有 schedule 与 workflow_dispatch。PR 增量看 dependency-review，PR 全量看 `audit:check`；要立即复核就在 Actions 手动 dispatch。                                                                                                                  |
| 需要重跑                             | Actions 里对失败 job 点 Re-run jobs，或手动 `workflow_dispatch`；没有自定义缓存需要清。定时任务按周触发，不等价于“改完立刻重跑”。                                                                                                                           |

## 证据与源码

- [`.github/workflows/osv-scanner.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/osv-scanner.yml) — 触发、权限、reusable workflow tag、`scan-args` 与 `fail-on-vuln`。
- [`osv-scanner.toml`](https://github.com/walnut-admin/walnut-admin/blob/main/osv-scanner.toml) — 生成的 OSV 配置投影与到期日。
- [`tooling/scripts/src/ci/osv-scan.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/osv-scan.ts) — 本地 `osv:scan` 的参数、版本常量、缺工具判据与安装指引。
- [`tooling/scripts/src/ci/security-policy.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/security-policy.ts) — `buildOsvConfig`、`IgnoredVulns` / `PackageOverrides` 与 90 天 TTL。
- [`tooling/scripts/src/ci/security-sync.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/security-sync.ts) — `security:sync` 的唯一写入口与离线约束。
- [`tooling/scripts/src/ci/security-reconcile.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/security-reconcile.ts) — 可选 GitHub 对账适配器与 `--emit-osv-config` 兼容委托。
- [`dependency-exceptions.yaml`](https://github.com/walnut-admin/walnut-admin/blob/main/dependency-exceptions.yaml) — 例外登记真源。
- [`tooling/scripts/src/ci/audit-baseline.json`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/audit-baseline.json) — `audit:check` 已知残余快照。
- [`tooling/scripts/src/ci/__tests__/osv-config.test.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/__tests__/osv-config.test.ts) — 投影与真源锁步、到期日与 `PackageOverrides` 用例。
- [`tooling/scripts/src/ci/__tests__/osv-scan.test.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/__tests__/osv-scan.test.ts) — 扫描参数、版本指引与 `isCi` 判据。
- [`tooling/scripts/src/ci/__tests__/security-sync.test.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/__tests__/security-sync.test.ts) — 投影可逐字重建与离线约束。
- [`tooling/scripts/src/lib/commands.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/lib/commands.ts) — `osv:scan`、`security:sync` 命令表条目。
- [依赖安全](/content/dependencies/security/) — 规则、操作手册、命令、GitHub 适配器与证据页入口。

相关阅读：[CI 流程总览](/content/infrastructure/ci/) ｜ [dependency-review.yml](/content/infrastructure/ci/dependency-review) ｜ [ci.yml](/content/infrastructure/ci/ci) ｜ [规则：三档处置、账本与门禁](/content/dependencies/security/policy) ｜ [操作手册：新增 / 升级依赖与告警处置](/content/dependencies/security/runbook) ｜ [CI/CD 与容器构建](/content/monorepo/ci-cd)
