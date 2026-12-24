---
docType: reference
owner: monorepo
---

# 依赖安全工具与命令参考

> **这一页回答什么**：依赖安全有哪些入口、各自读什么写什么、什么情况算失败。
> **读者**：执行新增 / 升级、处置告警或复核账本的人。
> **权威边界**：规则见 [规则：三档处置、账本与门禁](./policy)，操作顺序见 [操作手册](./runbook)；脚本行为以代码与实际输出为准。

## 主操作入口

### deps add

```bash
pnpm walnut deps add <pkg>@<exact> --to <workspace-package|root> [--dev]
```

- 新增依赖的单一入口：写 catalog 与目标 package 声明，再安装；成功后自动跑 `deps verify`。
- 先记录改动快照；遇到年龄或信任策略失败时回滚 catalog、manifest、锁文件的脏状态。
- 不自动加例外、override 或快照基线；不自动选 `latest`；版本必须是参数里给出的精确版本。
- 成功后按 [操作手册 · 新增依赖](./runbook#add-dependency) 继续补测试与验收。

### deps upgrade

```bash
pnpm walnut deps upgrade <pkg>@<exact>
```

- 把已有依赖升到给定精确版本，并更新 catalog / manifest / 锁文件；成功后自动跑 `deps verify`。
- 只接受 catalog 中已存在的普通精确版本条目；同名 override 与当前值相等时两处一起改。
- 不自动取 `latest`；跨 major 的钉版验证与四件套注释仍按 [规则页](./policy) 执行。

### deps verify

```bash
pnpm walnut deps verify
```

- 本地验收聚合：`deps:policy` → catalog↔锁文件锁步 → syncpack → dedupe → `audit:check`。
- 任一子项失败即整体不通过；它不等同于完整测试，改动面的构建与测试仍要另跑。
- 不执行 `osv:scan`；独立探测源的验收见下。

## 核心门禁与工具

| 命令                                           | 作用                                                | 读 / 写                                                            | 失败与输出要点                                                                                                   |
| ---------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `pnpm walnut deps:policy`                      | 供应链配置静态护栏                                  | 读 `pnpm-workspace.yaml`、锁文件与 package manager 约定            | 配置退化即红；检查 `strictDepBuilds`、`minimumReleaseAge`、`trustPolicy`、`blockExoticSubdeps`、精确豁免与过期项 |
| `pnpm walnut audit:check`                      | G1 主闸：`pnpm audit` 命中扣除例外登记后必须 ⊆ 快照 | 读 audit 输出、`dependency-exceptions.yaml`、`audit-baseline.json` | 快照外 `(GHSA, 包)` 即红；快照缺失是前置条件未满足（退出码 2）；已无命中的快照条目提示删除                       |
| `pnpm walnut audit:baseline --reason "<指针>"` | 生成 / 更新审计快照                                 | 写 `tooling/scripts/src/ci/audit-baseline.json`                    | 只用于真实可达且经评审暂存的项；`--reason` 必须是指针；不要用它接受新增欠账                                      |
| `pnpm walnut osv:scan`                         | 独立探测源：OSV-Scanner 扫描根锁                    | 读 `pnpm-lock.yaml` 与 `osv-scanner.toml` 投影                     | 命中投影外漏洞或投影条目过期即红；本地缺工具 SKIP（退出码 3）；CI 侧缺工具不能读作通过                           |
| `pnpm walnut security:sync`                    | 离线重建核心 OSV 投影                               | 读例外登记与快照；写 `osv-scanner.toml`                            | 不触网、不读 token；核心 OSV 投影入口；`--emit-osv-config` 仅兼容委托                                            |
| `pnpm walnut security:reconcile`               | 可选 GitHub 适配器的只读对账                        | 在线读 Dependabot 告警与规则状态                                   | 不写 GitHub、不执行 dismiss；需要凭据，不使用 GitHub 时不跑                                                      |

补充：

- `audit:check` 的通过条件是集合包含关系，不是数量比较；它也不接受 GitHub 告警状态作为证明。
- `osv:scan` 在本地没有找到工具时按契约 SKIP 并打印安装指引；CI 缺工具按失败处理。安装使用官方 release 二进制并校验 SHA256，不使用未经验证的社区 npm 包装。
- `security:sync` 写投影，不写例外登记或快照本身；改账本源文件后再运行它。
- `security:reconcile --emit-triage-rule` 是离线的可选 GitHub 适配投影生成，写 `dependabot-triage-rule.txt`；规则本体在 GitHub UI 维护，不参与核心门禁。`--emit-osv-config` 仅保留为 `security:sync` 的兼容委托。
- `security:reconcile` 的在线认证、分页与 dismiss 操作只属于 [可选适配器：GitHub](./github-adapters)；它不是核心告警处置的必需步骤。

## 投影、制品与源文件

| 文件                                                | 性质                                        | 谁写 / 怎么更新                                                                                  |
| --------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `dependency-exceptions.yaml`                        | 例外登记（源）                              | 人工按判据修改；带 owner / review-by                                                             |
| `tooling/scripts/src/ci/audit-baseline.json`        | 审计快照（源）                              | 只由 `pnpm walnut audit:baseline` 更新                                                           |
| `pnpm-workspace.yaml`                               | catalog / overrides / 供应链配置（源）      | `deps` 命令或人工修改                                                                            |
| `osv-scanner.toml`                                  | OSV 投影（生成物）                          | 由 `pnpm walnut security:sync` 重新生成；不要手改                                                |
| `tooling/scripts/src/ci/dependabot-triage-rule.txt` | GitHub auto-triage 文本投影（可选，生成物） | 由 `pnpm walnut security:reconcile --emit-triage-rule` 生成；仅供参考，规则本体在 GitHub UI 维护 |
| gitignored 的 `sbom/`                               | SBOM 制品（非门禁）                         | `pnpm walnut sbom` 生成 CycloneDX 清单；可挂发版资产或 CI artifact                               |

`security:sync` 的投影必须与账本锁步；改动例外登记或快照后不重新投影，锁步测试与对账会提示漂移。`sbom/` 是制品面，不参与 prepush 或 CI 判红。

## 最短验收命令

```bash
pnpm walnut deps verify
pnpm walnut osv:scan
pnpm walnut security:sync   # 仅当改动账本或快照后
```

判据与优先级见 [规则页](./policy)，日常操作与告警处置见 [操作手册](./runbook)。
