# 依赖安全治理调研（2026-12）：平台分诊、根因杠杆与死链上游

> **状态：调研 · 2026-12-08 定版（as-of 快照，不随代码维护）**
>
> **定位**：industry-research 栏目的专项调研——给「依赖安全长期治理」第一批次提供外部事实基线与
> 杠杆对照。配套实施计划见 [dependency-security-longterm-plan.md](../plans/dependency-security-longterm-plan.md)
> （与本篇同期创建）：它负责「怎么落、怎么验、分几批」；本篇只回答「现状是什么、业界怎么做、
> 据此该往哪走」，不写实施步骤。治理侧的判据与门禁已在
> [dependency-security.md](../monorepo/dependency-security.md)（三档处置 / G1-G4），本篇不重复。
>
> **读者**：评审与执行 D 系列批次的仓库所有者与 agent。
>
> **前情**：上一轮清账（[dependency-security-remediation-plan.md](../plans/dependency-security-remediation-plan.md)，
> 2026-12-04 实施）把 Dependabot 的 207 条 open 收到「登记面 + 1 条 hbs 残余」；本轮不是再清一次，
> 而是回答「清完之后，剩下的账怎么长期记、根因怎么拔」。
>
> **证据口径**：所有平台行为与工具能力的数字带 **2026-12-08 检索口径**；官方文档 / changelog 标
> 【官方】，博客 / 实测 / 社区仓库标【社区】；核不到原文或只有单一来源的条目进 §6。本篇是决策输入
> 而非长期事实库，引用前请按链接重核。

**关于「建议，非决定」**：§5 的适用性结论是调研输入；三条已拍板决策（独立工具锁 / Renovate /
osv-scanner）写在配套计划篇的 §1，本篇只为它们提供证据，不替代决策记录。

## 0. 结论先行

**一句话：平台侧能解决「看板噪声」，根因侧只能靠替换与隔离；补丁和接受登记都只是记账方式，
dedupe 是卫生门禁，可达性分析只能证明「可达」、不能机械证明「不可达」。**

1. **平台侧有结构化机制，但它是投影不是真源**：Dependabot auto-triage rules 接受
   GHSA / CVE / CWE / 包名 / scope / manifest / severity / EPSS 这些固定维度，创建时**回溯存量**；
   但规则只能网页建、**不可导出**、编辑不重评，且**每仓 10 条上限**。本仓 public，规则免费。
2. **「一包一条」会撞上限，按 `ghsa_id` 聚合才是正解**：2026-12-08 实测 open 41 条、涉 16 个包、
   登记簿 43 条 GHSA——按包拆要 16 条规则，按 GHSA 聚合成**一条**即可，且 GHSA 基本是包级的，
   不会像 `package:` 那样把该包未来新通告一起吞掉。
3. **本仓不适合开 security updates**：pnpm catalog 的锁文件破坏 bug 仍未关（#12244 / #14339），
   overrides 有被改写／整段丢弃的实证，`--frozen-lockfile` 仓上收益远小于风险。Renovate 是中期
   选项，但**必须冻结 overrides depType**，否则它会升级我们的安全下限。
4. **能永久删掉一条告警的只有三类动作**：升级到修复版、替换/移除依赖、dedupe 把父树合并掉。
   `patchedDependencies` 让包「不再可利用」但**告警不消失**；接受登记只是记账。因此杠杆排序是
   **替换 > 隔离 > 补丁 > dedupe > 独立审计 / 可达性**。
5. **死链上游有两片明确的根因树**：① Taro CLI → download-git-repo → download@7 → got@8 →
   decompress@4（critical、上游无补丁）+ git-clone（无 first patched）；② miniprogram-automator →
   jimp@0.6.8 → mkdirp@0.5.1 → minimist@0.0.8。前者适合**独立工具锁隔离**，后者有**直接替换件**
   （@weapp-vite/miniprogram-automator，ESM-only）。
6. **对本仓的适用性**：平台侧用「一条 ghsa_id 规则 + 含 auto_dismissed 的三向对账」把登记簿
   机械投影到看板；根因侧按「替换 automator → 处置 hbs → 隔离 Taro → dedupe 门禁 → OSV 第二权威」
   推进。**不做**：Dependabot version/security updates、`pnpm dlx` 跑 Taro build、用可达性结论
   自动删登记。

## 1. 调研背景：41 条告警的构成

### 1.1 读数（2026-12-08 实测）

| 口径                 | 读数                                                                            |
| -------------------- | ------------------------------------------------------------------------------- |
| Dependabot open      | 41 条（16 个包；severity 2 critical / 11 high / 24 medium / 4 low）             |
| 命中 `auditConfig`   | 40 条——登记簿本身 43 条 GHSA，说明有 3 条登记当前无 open 告警（已修或上游撤回） |
| 命中 audit 快照      | 1 条——hbs / GHSA-7f5c（真实可达、上游 `patched_versions` 为 null）              |
| 两边都不在（新欠账） | 0 条                                                                            |

关键事实：**这 41 条一条都不是「新洞」**。40 条是 pnpm 侧已按判据 ①②③ 接受的登记项，GitHub
看板不认 pnpm 的登记，所以继续开着；1 条是快照里的 hbs 欠账。也就是说，当前看板的问题不是
「漏洞多」，而是**一本账没有投影到另一本账上**。

### 1.2 三条结构性问题

1. **死链上游树**：告警集中在两棵无法靠「升 catalog」修掉的树上——Taro CLI 链（`taro init`
   模板下载链，`decompress@4.2.1` critical 上游无补丁、`git-clone` 无 first patched）与
   automator → jimp 链（Jimp 0.x 已不在安全支持范围）。它们不是「没升级」，是**上游已死**。
2. **登记面在 GitHub 看板无结构化投影**：`pnpm audit` 认 `auditConfig`，Dependabot 不认；
   季度对账是人工读 `security:reconcile` 输出再逐条 dismiss，没有平台层的「自动承接」。
3. **依赖升级仍是纯人工批次**：没有 version-update 自动化（有意取舍，见
   [dependency-security.md](../monorepo/dependency-security.md) §3 G4）；catalog 升级、
   override 退役、lockfile 维护全靠人记得做。

### 1.3 本轮要回答的三个问题

- **平台侧**：Dependabot 自己有没有「结构化、批量、可回滚」的接受机制？边界与坑在哪？
- **根因侧**：除了 overrides 与接受登记，还有哪些杠杆能把告警从账本上**真正删掉**？
- **适用性**：哪些机制在本仓「catalog + 单锁 + `--frozen-lockfile` + 73 条 override」的形态下成立？

## 2. 平台侧机制

### 2.1 Dependabot auto-triage rules（官方自动分诊）

**状态与免费边界**【官方】：自定义 auto-triage rules 于 2024-06-26 GA
（[changelog](https://github.blog/changelog/2024-06-26-dependabot-auto-triage-rules-are-generally-available)）。
public 仓库免费；private / internal 仓库的 repo 级自定义规则需要 GitHub Code Security 付费档。
本仓 `gh repo view` 为 public，因此这条路径可用。GitHub 自带的 preset（dev-scoped 低影响自动
dismiss、恶意包 dismiss）对所有仓库可用，preset 不计入自定义规则上限。

**可匹配维度**【官方】：CVE、CWE、dependency scope（runtime / development）、ecosystem、
GHSA、manifest path（仅 repo 级）、package name、patch availability、severity、EPSS
（[how-to](https://docs.github.com/en/code-security/dependabot/dependabot-alert-rules/customizing-alert-rules-to-prioritize-dependabot-alerts)）。
官方**没有发布正式语法**（没有仓库内 YAML），2026-08 的实测给出了 UI 实际接受的键与语义
（[DevelopersIO 实测](https://dev.classmethod.jp/articles/dependabot-auto-triage-rules-sandbox-test/)）：

| 键           | 值                                   | 坑                                          |
| ------------ | ------------------------------------ | ------------------------------------------- |
| `severity:`  | critical / high / **moderate** / low | 不是 `medium`；写 `medium` 会被 UI 拒       |
| `package:`   | 包名                                 | 逗号分隔**静默 0 命中**；多值要重复键（OR） |
| `ghsa_id:`   | ID 原样                              | 文档说 "GHSA ID"，实际键名是 `ghsa_id`      |
| `cve_id:`    | ID 原样                              | —                                           |
| `scope:`     | runtime / development                | —                                           |
| `manifest:`  | **完整路径**                         | **不支持通配符**；逗号同样静默 0 命中       |
| `cwe:`       | 纯数字                               | 写 `1321`，不是 `CWE-1321`                  |
| `epss:`      | `>0.1` 之类比较式                    | —                                           |
| `ecosystem:` | npm 等                               | —                                           |

语义：**不同键之间 AND，重复同一键之间 OR**（等价 `WHERE package IN (...) AND scope = ...`）。
同一规则里 `package:` 与 `ghsa_id:` 都写多值会得到**笛卡尔积**——无法表达「这批 (GHSA, 包) 对」
这种集合。这是登记簿投影最关键的表达力缺口：本仓的登记单元恰好是 (GHSA, 包)，但 GHSA 基本
是包级的，所以**只按 `ghsa_id` 写一条规则**即可；反过来按包写会把同包未来新通告一起吞掉。

**动作与结果**【官方 + 实测】：动作只有两类——Dismiss alerts（indefinitely / until a patch is
available）与 Open a pull request（要求 security updates 关闭）。结果是
`resolution: auto-dismiss`，**不是**五种人工理由之一；API 里表现为 `state = auto_dismissed` +
`auto_dismissed_at`，`dismissed_reason` / `dismissed_comment` 均为 `null`（本仓 #280 / #177 / #159
实测）。人工 dismiss 才有 `fix_started / inaccurate / no_bandwidth / not_used / tolerable_risk`
五选一，comment 上限 280 字符。**因此「reason 指针」落不到告警上**，指针只能留在规则名与仓库文档里。

**repo 级 vs org 级**【官方】：repo 管理员可在 Settings 建规则；org 规则可选 Enforced（仓库不可改删）
或 Enabled（仓库可关），冲突时 org 优先；**dismiss 规则永远先于 PR 规则执行**；org 级不能用
manifest path。

**导出 / 审计 / IaC**【官方 + 实测】：**没有公开 REST / GraphQL / Terraform 接口**，规则定义
无法导出或导入；审计只能看 org / enterprise audit log 的
`vulnerability_alert_rule.create/update/delete/enable/disable/force_*` 事件，结果面用
`state=auto_dismissed` 过滤或 webhook 的 `auto_dismissed` / `auto_reopened`。结论：**真源必须
留在 `auditConfig`，规则只是投影**，必须把生成规则的过程固化成脚本。

**坑位清单（都会影响「一劳永逸」的可靠性）**：

1. **每仓 10 条上限**（GA 后仍执行）；**disabled 规则也占坑**，第 11 条只是按钮变灰、无报错；
   preset 不计入。
2. **规则不是持续评估**：只在「新建规则（回溯存量，数秒生效）/ 删除规则 / 新告警产生」时评估；
   **编辑规则不会重评**，要改就得删了重建。
3. **PR 规则只对新告警生效**（存量不回溯）。
4. **删除规则会把该规则 dismiss 的告警全部重开**，并清空 `auto_dismissed_at`——这既是回滚手段，
   也是误删的代价。
5. **人工 dismiss / reopen 过的告警，此后永久退出自动分诊**——不能用「手动重开」来测试规则。
6. **元数据变化会 auto_reopen**（如 dev → runtime、通告修订、`reintroduced`）。
7. **规则无法表达 (GHSA, 包) 集合**：多值 `package:` + 多值 `ghsa_id:` 是笛卡尔积。
8. **auto-dismiss 的告警没有 reason / comment**，审计面只有规则名 + audit log + 仓库文档。

### 2.2 为什么不开 security updates（pnpm 特有的风险）

**能力**【官方】：security updates 是仓库/组织 Settings 的独立开关，不依赖 dependabot.yml；
若想「有配置但只跑安全更新」，用 `open-pull-requests-limit: 0`。本仓现状：security updates
`disabled`，无 `.github/dependabot.yml`——纯告警模式。

**风险（2025-2026 仍未关的实证）**：

- **pnpm catalog 支持已 GA**（2025-02-04 changelog），但锁文件破坏类 bug #12244（把锁内
  specifier 从 `catalog:` 改成具体版本，`--frozen-lockfile` 直接红）与 #14339（更新 catalog 后
  锁文件丢 catalog 条目）**至今 open**（[#12244](https://github.com/dependabot/dependabot-core/issues/12244)、
  [#14339](https://github.com/dependabot/dependabot-core/issues/14339)）。
- **overrides 会被顶掉**：pnpm 10+ 的 overrides 真源在 `pnpm-workspace.yaml`，`package.json` 的
  `pnpm.overrides` 被静默忽略；社区实证 Dependabot 会改写 `package.json` 的 `pnpm.overrides`、
  并在重生成锁文件时**整段丢掉 lockfile 的 `overrides:` 块**（[Fission-AI/OpenSpec #1812](https://github.com/Fission-AI/OpenSpec/issues/1812)）。
  官方也说明：父依赖约束挡路时 Dependabot 不能修 transitive，只在告警上报错。
- **pnpm 12 双文档 lockfile 事故**：2026-10-20 的 changelog 明确「pin 了 pnpm 版本时 pnpm 12
  写两个 YAML document，dependency graph 暂不解析，告警/安全更新不会产生、旧告警可能被关」；
  社区另记录过某仓 35 条告警在 6 秒内被自动关闭（[dependabot-core #15904](https://github.com/dependabot/dependabot-core/issues/15904)）。
  本仓锁文件正是双文档，2026-11-03 已修复、12 月仍在新产告警；**但上线任何基于告警的自动化前，
  先用 `dependency-graph/sbom` 确认依赖图不是空壳**。

**大仓分工的行业事实**【社区】：ant-design 用 Dependabot（`cooldown.default-days: 7`、按
production/development 分组）；vite / vue-core / nuxt / element-plus / astro 这些 pnpm monorepo
全部用 Renovate。**Dependabot 胜在零运维的告警与安全 PR，Renovate 胜在 monorepo 的批量策略。**

### 2.3 Renovate 的大仓实践

**两条漏洞通道**【官方配置文档】：

- `vulnerabilityAlerts`：读 GitHub 的 Dependabot alerts（需开 dependency graph + alerts）。
  默认 `rangeStrategy: update-lockfile`、`prCreation: immediate`、`vulnerabilityFixStrategy: lowest`
  （取最低修复版本），并且**无视 schedule / prHourlyLimit / commitHourlyLimit**——漏洞 PR 插队，
  只能单独设 `prConcurrentLimit`（[配置](https://docs.renovatebot.com/configuration-options/#vulnerabilityalerts)）。
- `osvVulnerabilityAlerts`：查 OSV 离线库，**仍是 experimental**，**只覆盖直接依赖**，
  不含 Docker。

**pnpm 专属能力与坑**【官方 + 社区】：

- **catalog 支持已成熟**：`pnpm-workspace.yaml` 默认匹配，catalog 依赖的 depType 是
  `pnpm.catalog.<catalogName>`（PR #33376，随 39.138.0 发布）；nuxt 已用
  `matchDepTypes: ["pnpm.catalog.nitropack"]` 做定向约束。
- **overrides 会被当依赖提取并升级**：`pnpm-workspace.yaml` 的 `overrides:` 的 depType 是
  **`pnpm-workspace.overrides`**（老位置是 `pnpm.overrides`）。已有项目踩过「规则只 match 旧
  depType，安全钉被升级跨线」的事故——**用 Renovate 必须显式冻结 override 条目
  （`enabled: false` 或 `allowedVersions` 钉住），否则它会动我们的安全下限**。
- `postUpdateOptions: ["pnpmDedupe"]` 在 Renovate 配置里可用，vite / vue-core 都在用；
  配合 `minimumReleaseAge` 可以保留本仓的 24h 龄期语义。

**大仓实例（都是 pnpm monorepo）**：

| 仓库         | 配置要点                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------- |
| vite         | `config:recommended` + `schedule:weekly` + `group:allNonMajor`、`pnpmDedupe`、`minimumReleaseAge: 1440` |
| vue-core     | 同上，`minimumReleaseAge: 24 hours`，按 test/build/lint 分组                                            |
| astro        | 额外开 `lockFileMaintenance.enabled: true`，non-major 全组                                              |
| element-plus | `vulnerabilityAlerts.enabled: true`，dependencies/peerDependencies 关闭，以 devDeps 为主                |
| nuxt         | 多 base 分支 + catalog 定向规则                                                                         |

**两种范式**：①「定期 lockfile 维护批」——一个 PR 把间接依赖整体抬升，噪音低、能顺手清一批告警，
但爆炸半径大；②「告警驱动修」——精准、可解释，但 PR 数线性增长，pnpm 的 override / catalog
场景容易卡在「父约束不允许」。**通行做法是两者叠加**：每周 lockfile maintenance + 安全 PR 插队

- 非 major 分组自动合并。

### 2.4 可达性分析（reachability）

GitHub 原生 **reachability analysis** 于 2026-10-28 公测：CodeQL 调图判定可达性，**永不自动
关闭 / dismiss**，面向 GHEC + JS/TS + npm/yarn/pnpm（[changelog](https://github.blog/changelog/2026-10-28-prioritize-dependabot-alerts-with-reachability-analysis)）。
商业与 OSS 工具的现状：

| 工具                 | 形态      | 覆盖 / 成熟度                                           | 关键限制                                                     |
| -------------------- | --------- | ------------------------------------------------------- | ------------------------------------------------------------ |
| Snyk                 | 商业      | JS/TS 的 npm/pnpm/yarn 已 GA，官方称覆盖 98% applicable | 「No path found」不是不可达的证明；CLI 可达性仍 Early Access |
| Endor Labs           | 商业      | 函数级调用图，npm/pnpm；约 91% 噪声削减                 | 需要成功构建；构建失败降级到 precomputed                     |
| Semgrep Supply Chain | 商业      | JS/TS/pnpm；漏洞版本 + 代码模式匹配，覆盖 critical/high | 不是完整调用图；传递依赖可达性曾为 beta                      |
| Socket               | 商业      | 全应用给 reachable / unreachable；可导出 OpenVEX        | precomputed 只能给「可能可达」                               |
| Reachble             | OSS 0.1.3 | 函数级 + HTTP 入口评分，输出 VEX                        | 极早期、采用率很低，适合试验不适合生产门禁                   |
| jarl / codetalker    | —         | 未找到可信的 npm 可达性工具                             | 不建议作为选型依据                                           |

**「机械证明不可达」走不远**：静态分析可以证明「存在一条路径」，很难证明「不存在任何路径」；
JS 的动态 `require`、反射、plugin 加载、CLI 参数分发、bundler DCE 都会制造假阴性。对 dev
tooling（Taro `init`、miniprogram-automator、electron-builder）尤其不友好——这些路径由 CLI
动态加载，工具很难给可靠结论。**可行用法是 triage 优先级**，若要把结论固化就出 VEX
（OpenVEX 的 `not_affected` + justification），并人工 review + 到期复审。

**2026-12-14 复核（本仓适用性）**：GitHub 原生 reachability analysis 需要 GitHub Enterprise
Cloud，本仓个人账号 Free 不可用（实测 alert 的 `reachability.verdict = disabled`），因此本仓的
可达性仍由人工沿锁文件链路判定；若未来转入 GHEC，可开启该能力作为排序信号（仍不自动 dismiss）。

### 2.5 2025-2026 时间线（与本主题相关）

| 时间       | 变化                                                             | 来源                                                                                                                                                                                                       |
| ---------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2025-02-04 | Dependabot 支持 pnpm workspace catalogs GA                       | [changelog](https://github.blog/changelog/2025-02-04-dependabot-now-supports-pnpm-workspace-catalogs-ga/)                                                                                                  |
| 2025-02-19 | alerts 内置 EPSS，并成为规则可匹配维度                           | [changelog](https://github.blog/changelog/2025-02-19-dependabot-helps-users-focus-on-the-most-important-alerts-by-including-epss-scores-that-indicate-likelihood-of-exploitation-now-generally-available/) |
| 2025-07-29 | 组织级**批量** dismiss / reopen GA                               | [changelog](https://github.blog/changelog/2025-07-29-managing-dependabot-alerts-with-batched-updates-is-now-generally-available/)                                                                          |
| 2025-12    | delegated alert dismissal（请求-审批）                           | [docs](https://docs.github.com/en/code-security/concepts/security-at-scale/delegated-alert-dismissal)                                                                                                      |
| 2026-03-17 | malware alerts（npm，opt-in）                                    | [changelog](https://github.blog/changelog/2026-03-17-dependabot-now-detects-malware-in-npm-dependencies/)                                                                                                  |
| 2026-07-14 | version updates 默认 3 天 cooldown（security updates 不延迟）    | [changelog](https://github.blog/changelog/2026-07-14-dependabot-version-updates-introduce-default-package-cooldown/)                                                                                       |
| 2026-10-20 | 支持 npm 12 / pnpm 11、12 / Bun 1.4（附双文档 lockfile 限制）    | [changelog](https://github.blog/changelog/2026-10-20-dependabot-now-supports-npm-12-pnpm-11-and-12-and-bun-1-4)                                                                                            |
| 2026-10-28 | reachability analysis 公测（永不自动 dismiss）                   | [changelog](https://github.blog/changelog/2026-10-28-prioritize-dependabot-alerts-with-reachability-analysis)                                                                                              |
| 2026-11-16 | dismissal **请求**有效期从 1 周延长到 1 年                       | [changelog](https://github.blog/changelog/2026-11-16-dependabot-alert-dismissal-requests-now-last-one-year/)                                                                                               |
| 2026-12-08 | 一年无活动的仓库**自动暂停** alerts（归档而非删除，push 即恢复） | [changelog](https://github.blog/changelog/2026-11-10-dependabot-alerts-will-pause-on-inactive-repositories/)                                                                                               |

另：**security campaigns 不支持 Dependabot alerts**（只覆盖 code scanning / secret scanning）；
`dependency-review-action` 已到 v5，支持 `allow-ghsas` 输入（把已接受的 GHSA 清单变成「PR 不为
已接受通告变红」的闸）与 `show-patched-versions`。

## 3. 根因侧杠杆

> 判断口径：**能不能把一条告警从账本上删掉**。能删的只有升级、替换/移除、dedupe；补丁与接受
> 登记改变的是风险或记账方式。

### 3.1 `patchedDependencies`：能力、成本与边界

**机制**【官方】：`pnpm patch <pkg>@<ver>` → 编辑临时目录 → `pnpm patch-commit <dir>`，生成
patch 文件并登记到 `patchedDependencies`。键支持精确版本、版本范围、纯包名，优先级「精确 >
范围 > 包名」。pnpm 11+ 配置位置迁到 `pnpm-workspace.yaml`；`allowUnusedPatches` 默认 `false`
（补丁没被应用会失败）；`ignorePatchFailures` 在 pnpm 11 已移除，**补丁失败一律抛错**。patch
内容写入 lockfile 哈希；同一包多版本要分别打补丁。patch 只改文件内容，**不能改依赖图**——改
版本用 `overrides`，官方明确不建议在 patch 里动 `package.json` 的 dependencies。

**成本不是一次性的**——公开仓库里最完整的「patch 替代 accept」案例是 OpenDigitalProductFactory
对已归档的 `image-size@1.2.1` 打 ICNS 死循环补丁（[案例文档](https://github.com/OpenDigitalProductFactory/opendigitalproductfactory/blob/23ab55d11ce5e8716a5b6ad9b479603b1d3d17cc/docs/architecture/dependency-reduction-routine.md)、
[提交](https://github.com/OpenDigitalProductFactory/opendigitalproductfactory/commit/fd58e605956bf13763c68759e7d587cc47e2e38d)）：

- 触发条件写清：上游归档、无修复版本、无 drop-in replacement、调用点不在自己手里、能用回归
  测试证明缺陷；
- 做法：8 行补丁 + 先写 RED 回归测试 + `vuln-baseline.json` 的 reason 从 `tolerated` 改成
  `patched`，设 2027-02-15 到期复审；
- 关键坑：**patch 不会消除告警**——版本号没变，OSV / Dependabot 仍匹配 `image-size@1.2.1`，
  baseline 行必须保留；patch 精确绑定版本，父依赖一升级就安装失败，这是刻意的「强制复审」；
- 结局：2026-09-06 补丁被撤销——`pnpm dedupe` 把重复的 `metro@0.84.4` 合并到 `0.84.5`，后者
  不再依赖 `image-size`，包、补丁、回归测试与 baseline 行一起消失。

**两个容易忽略的风险**：① **patch 文件本身是代码**——pnpm 自身曾有 CVE-2026-50015：恶意 patch
可通过路径穿越在安装时写/删任意文件（10.34.0 / 11.4.0 修复），补丁必须走 code review；
② **patch 适合最后一档**：上游已死、改动很小、无法替换。批量治理用它会把维护成本乘 N。

**与 overrides 的分工**：上游有修复版但父依赖卡住 → override；上游没修复版、缺陷很小 → patch；
不要用 patch 改版本。

### 3.2 `dlx` 与多锁隔离

**`pnpm dlx` 的真实行为**【官方 + PR】：从 registry 取包、在独立缓存目录安装执行，不写入项目
`package.json` 或主 lockfile；缓存默认 `dlxCacheMaxAge: 1440` 分钟。供应链策略**部分继承**：
pnpm 12 的 dlx 只从调用方 `pnpm-workspace.yaml` 继承 `registries`、`minimumReleaseAge*`、
`trustPolicy*`、`trustLockfile`、`catalog/catalogs`、fetch 重试/超时等 allowlist；缓存键包含
生效的 overrides / packageExtensions / 供应链策略，避免「宽松策略下的缓存被严格策略复用」。
**但 workspace 的 `overrides` / `packageExtensions` / `blockExoticSubdeps` 默认不继承到 dlx**
（v12 会丢弃，除非用 `--config.*` 或 `PNPM_CONFIG_*` 显式带入）。也就是说：主锁靠 73 条
override 修的传递依赖，换成 `pnpm dlx` 工具后这些修复**不会自动跟过去**。

`npx -y` 是另一套逻辑：**不读 pnpm 的 minimumReleaseAge / trustPolicy**，CI 里用等于绕开刚
建立的供应链策略。

**多锁隔离**【官方 + 公开案例】：

- `sharedWorkspaceLockfile` 默认 `true`；设 `false` 后每个 workspace 项目各自维护 lockfile。
  但这是「每个 workspace 项目一个锁」，不是「把某个工具单独拎出去」。
- 要让工具彻底离开主树：**放在 workspace `packages` glob 之外，给它独立 `package.json` +
  独立 lockfile**，CI 里单独 install、单独扫描。
- **根 overrides / patches 不会传播到独立锁**——公开案例明确记录：root overrides 到不了独立
  workspace，必须每个 root 重复安全 floor，否则 mobile 树会重新拉进旧版本。
- 公开实现里最接近「结构化治理」的是 OpenDigitalProductFactory：把 `apps/mobile` 做成独立
  workspace + 独立 lockfile，用 `lockfile-roots.mjs` 登记所有锁文件根，每个供应链门禁遍历所有
  root。plyr 用 `sharedWorkspaceLockfile: false` 做 changelog 隔离（机制可用、理由各异）；
  DefinitelyTyped 的 `lockfile: false` 是类型仓的特例，不能当应用仓范式。
- **没有找到把 electron-builder / taro-cli 整体搬出主锁的公开大仓案例**。公开资料是：自包含
  CLI 用 dlx（Nx 的 `nx-cloud`）；复杂工具用 `pnpm deploy` 打成隔离目录再在目录外调用
  （electron-builder 的 monorepo hoisting 问题有专门 issue）。Taro 官方仍建议本地/全局安装
  `@tarojs/cli` 并保持 CLI 与项目依赖版本一致，**不建议用 dlx 跑 Taro build**。

**判断**：dlx 只适合自包含、无项目插件解析、无传递修复依赖的 CLI；Taro / electron-builder
适合「独立 tooling workspace」或「pnpm deploy 后调用」。

### 3.3 `pnpm dedupe`：能做门禁，但只是卫生门禁

- `pnpm dedupe` 在「某个较新版本能满足所有范围」时移除旧副本；`pnpm dedupe --check` 不安装、
  不改 lockfile，**有可去重项就非零退出**，可直接做 CI 门禁。
- `--check` 会忽略 registry 后来变化的 `deprecated` 标记与「更强哈希算法」变化（如 sha1 → sha512），
  但仍报告弱算法、不同摘要、CRLF / BOM 导致的字节变化；它会安装 `configDependencies` 并可能
  记录其变化。
- pnpm 12.6 起有 `autoDedupe`，安装时自动合并兼容版本；但 **frozen CI install 不会主动 dedupe**，
  所以门禁仍有价值。
- 能力边界：只能合并「同 major、range 可交集」的旧副本，不能合并 major 冲突，也不能解决 peer
  context 造成的多副本（后者要 `pnpm-lock-buddy` 这类第三方工具）。
- 与 overrides 的顺序：**先 overrides 收敛范围，再 dedupe 合并**；精确 pin 的 override 会固定
  版本，dedupe 不会违背它；过宽或冲突的 override 反而可能制造新的多副本。
- **预算化**：公开案例把「resolved components / duplicated names / excess instances /
  multi-major names」做成预算，增长即失败——他们记录过「其他门禁全绿时，34 个组件和 19 个重复名
  悄悄长回来」。

**判断**：低成本、官方原生的好门禁，但**不是安全门禁**；偶尔能像 image-size 案例那样直接把
漏洞包 dedupe 出树，不能替代替换 / 补丁。

### 3.4 OSV-Scanner 与 SBOM

**`osv-scanner.toml` 的 `[[IgnoredVulns]]`**【官方】：

```toml
[[IgnoredVulns]]
id = "GHSA-xxxx-xxxx-xxxx"
# effectiveUntil = 2027-02-15  # 可选：到期后 ignore 失效、重新报红
reason = "only used by taro init; vulnerable path not executed in build"
```

- 字段：`id`、`reason`（**可选**）、`effectiveUntil`（旧资料里的 `ignoreUntil` 是过时写法；
  以所用版本文档为准）。`reason` 在 schema 里可选 ⇒「必须写理由」要靠自己的 CI lint 强制。
- 忽略一个 ID 会同时忽略它的别名（CVE / GHSA 等价项）；配置**不向子目录传播**，每个目录的
  `osv-scanner.toml` 只作用于本目录文件，`--config` 可全局覆盖。
- **它不是同款门禁**：OSV 没有「只减不增」的快照语义，没有 `audit:check` 那种基线棘轮；它只是
  按 ID 忽略 + 可选到期。**基线 / 快照层仍要自己维护。**

**锁文件与 SBOM**：`pnpm-lock.yaml` 是原生支持锁文件；v2 支持 CycloneDX / SPDX SBOM 输入与
JSON / SPDX / CycloneDX 输出；但 **guided remediation 对 pnpm 锁文件没有官方支持**，别指望
`osv-scanner fix` 自动改 `pnpm-lock.yaml`。

**与 `pnpm audit` 的关系**：`pnpm audit` 查 npm registry 的 bulk advisories 端点，响应只有
GHSA、没有 CVE；`osv-scanner` 查 OSV.dev，天然带 CVE / GHSA 别名与跨生态数据。两者是**独立
数据源**，适合互相校验。pnpm 12 的 audit 配置已迁移：**`audit.ignore` 是新名字**，
`auditConfig.ignoreGhsas` 仍被读取但已弃用（两者同时出现时 `audit` 段优先并打印警告）；
**`audit.ignorePrune: true`** 让 `pnpm audit --fix` 自动删除不再出现的 ignore 条目。pnpm 12
还原生支持 `pnpm sbom --sbom-format cyclonedx|spdx`（CycloneDX 1.7 / SPDX 2.3，`--prod` 只含
运行时依赖，devDependencies 标 `scope: excluded`），比让 OSV 反向生成更贴近 pnpm 的依赖语义。

### 3.5 死链上游的替换 / 隔离候选

#### A. Taro CLI → download-git-repo → download → got@8 → decompress / minimist

证据：`@tarojs/cli@4.3.3` 仍依赖 `download-git-repo@^3.0.2`；后者最后发布于 2023-09、GitHub
仓库已 404，依赖 `download@^7.1.0`（got@8 + decompress@^4.2.0）与 `git-clone@^0.1.0`；
`decompress@4.2.1` 的压缩包逃逸（GHSA-mp2f，critical）**上游无修复版**；`git-clone` 的
CVE-2022-25900 影响 `<= 0.2.0`、**无 first patched**。可行路径按治本程度排序：

1. **替换调用点**：模板下载逻辑若在自己代码里，用 `giget`（UnJS，零依赖）或 `tiged` 替代
   `download-git-repo`。
2. **用维护 fork 替换传递依赖**：`download` → `@xhmikosr/downloader`（got 14 +
   `@xhmikosr/decompress@11.x`）；`decompress` → `@xhmikosr/decompress`；`git-clone` →
   `git-clone-safe`。可通过 npm alias + override 尝试，跨 major 必须先跑集成测试。
3. `dl-git-repo-safe`：API 兼容的 drop-in，修了 git-clone 注入，但仍依赖旧 `download@7` 链，
   **没解决 decompress / got**，只能算部分修复。
4. **隔离 Taro CLI**：若 `download-git-repo` 只在 `taro init` 触发、构建不触发，最经济的是把
   Taro CLI 放进独立 tooling workspace / lockfile，单独扫描、单独接受；不要让整棵 Taro 树进入
   主应用审计与 SBOM。**不要用 `pnpm dlx @tarojs/cli` 跑 build**（临时缓存 + 不继承 overrides +
   项目插件解析）。

#### B. miniprogram-automator → jimp@0.6.8 → mkdirp@0.5.1 → minimist@0.0.8

`miniprogram-automator@0.13.0`（2026-10 发布）仍依赖 `jimp@^0.6.4`，Jimp 0.x 已不在安全支持
范围；链上 `minimist@0.0.8` 的 prototype pollution 已在 1.2.3/0.2.1 修复、CVE-2021-44906 在
1.2.6 修复。三条路：

1. **最小修复**：override `minimist >= 1.2.6`，但要回归 `mkdirp@0.5.1` 兼容性（本仓批 3 已做，
   仍留 `jimp@0.6.8` 整棵树）。
2. **更好的替换**：`@weapp-vite/miniprogram-automator`（1.5.x，2026-12 仍在发版）自称「完全兼容
   微信 miniprogram-automator 的现代化替代实现」，依赖只有 `ws`、`obug`、`@weapp-vite/qr`，
   **没有 jimp 链**；但它是 **ESM-only**，仍需本机 DevTools，迁移要用现有用例回归。
3. `wxa-runner`（0.14，社区 0.x）用官方基础库在普通 Chrome 里跑、Playwright 测试，不需要
   DevTools，适合 Linux CI；成熟度不足。`miniprogram-ci` 是上传/预览工具，自己仍带
   `jimp@0.16.1`，不能指望它清树。

#### C. hbs

`hbs@4.4.0` 在 2026-10 仍在发版、依赖 `handlebars@4.7.10`，**它不像 decompress / git-clone
那样是死项目**——但本仓的 GHSA-7f5c 是 hbs 自身的原型污染，advisory 的 `patched_versions` 为
null（无修复版）。因此「升级 / override」在本条上不成立，只剩：① 用 `pnpm patch` 打最小补丁
（成本按 §3.1，且**告警保留在快照**）；② 移除 `setViewEngine('hbs')`、邮件模板改直用 tree 内
已干净的 `handlebars@4.7.10`（代码级改动，验收 = 真实邮件渲染）。两者都要真实渲染验收，不能
只看编译。

## 4. 杠杆对比

| 杠杆                                                                    | 类型               | 治本程度                     | 维护成本                                    | 适用判断                                                     |
| ----------------------------------------------------------------------- | ------------------ | ---------------------------- | ------------------------------------------- | ------------------------------------------------------------ |
| 替换 / 移除死依赖（giget、`@xhmikosr/*` fork、`@weapp-vite` automator） | 第三方维护包       | **最高**：依赖消失，告警可删 | 中：改调用点 + 回归测试                     | 有可用替代时首选；automator 链、Taro 模板下载、decompress 链 |
| 自打补丁 `patchedDependencies` + 回归测试 + baseline reason             | pnpm 官方          | 高：风险消除，**告警不消失** | 高：补丁 + 精确 pin + 每次升级复审 + 到期日 | 上游无修复、无法替换、改动很小；image-size 是范式            |
| 工具链隔离（独立 workspace/lockfile + per-root 扫描）                   | pnpm 官方 + 自建   | 高：缩小主树 / 爆炸半径      | 中：多锁编排、策略在每个 root 重复          | Taro / electron-builder 等巨树；root overrides 不传播        |
| `pnpm dedupe --check` + 重复预算                                        | pnpm 官方          | 中：只消同 major 可交集副本  | 低：CI 加一步 + 预算统计                    | 所有仓库；偶尔能把漏洞包 dedupe 出树                         |
| OSV-Scanner + reason/`effectiveUntil` + SBOM；reachability 仅 triage    | Google 官方 / 商业 | 中：治理与独立审计，不直接修 | 中：第二套配置 + 到期复审                   | 跨源复核、结构化接受、SBOM；reachability 不能替代接受登记    |

补充：`pnpm audit --fix` / `--fix=update` 是官方原生自动修复（会加 overrides 或更新 lockfile，
并把 minimum patched version 加入 `minimumReleaseAgeExclude`），但会破坏带注释 overrides 的
可读性，建议只在 `--interactive` 下用。

## 5. 对本仓的适用性结论

### 5.1 平台侧：一条规则 + 三向对账

- **可做**：从 `auditConfig` 生成**一条** `ghsa_id` 聚合的 auto-triage 规则（Dismiss →
  indefinitely），规则名带审计指针；创建时回溯存量 40 条，将来同通告 `reintroduced` 也会被接住；
  删规则即整体回滚。**hbs 必须排除**（真实欠账，要保持 open）。
- **必须接受**：告警上没有 reason / comment；规则不可导出 ⇒ 真源仍是 `auditConfig`，生成过程
  要固化成工具并做**漂移检测**；编辑不重评 ⇒ 改清单要「删了重建」；10 条上限要求规则**按 GHSA
  聚合**而不是按包。
- **配套**：把 `security:reconcile` 扩成三向对账（`open` + `auto_dismissed` vs `auditConfig` vs
  audit 快照），否则「规则活过登记簿」（某条已被 override 修掉、却仍被规则永久压制）没人发现。

### 5.2 根因侧：替换 > 隔离 > 补丁 > dedupe

| 根因                              | 本仓结论                                                                                       | 对应批次 |
| --------------------------------- | ---------------------------------------------------------------------------------------------- | -------- |
| automator → jimp 链               | **替换**：`@weapp-vite/miniprogram-automator`（ESM-only，验收 = miniapp e2e 用例回归）         | D6       |
| hbs（GHSA-7f5c，无补丁）          | **先评估代码级出路**（移除 `setViewEngine('hbs')` 直用 handlebars），patch 为备选              | D7       |
| Taro CLI 死链树                   | **隔离**：独立工具锁，per-root 扫描；root overrides 不传播要在每个 root 重设下限               | D8       |
| 多副本共存（73 条 override 之后） | **dedupe 门禁 + 重复预算**；先 overrides 收敛、再 dedupe 合并                                  | D3       |
| 升级仍是纯人工批次                | **Renovate**：`vulnerabilityAlerts` + 周度 lockfile maintenance + `pnpmDedupe`；overrides 冻结 | D4       |
| 只有一套数据源                    | **OSV-Scanner 第二权威 + SBOM 制品面**；`audit.ignore` / `ignorePrune` 跟进 pnpm 12 新键名     | D3/D5    |
| 可达性                            | **只用于 triage**，不用于自动删登记（dev tooling 的假阴性风险最高）                            | —        |

### 5.3 明确不做

1. **不开 Dependabot version updates / security updates**：pnpm catalog 的锁文件破坏 bug 未关，
   overrides 有被改写 / 丢弃实证；本仓 `--frozen-lockfile` + 73 条 override 的形态承受不起。
   将来若开，只对 minor/patch + 分组 + 低频。
2. **不用 `pnpm dlx` 跑 Taro build / electron-builder**：不继承 overrides、项目插件解析不可控。
3. **不用可达性结论自动删登记**：Snyk 官方都写明「No path found」不是不可达证明。
4. **不把 patch 当清账手段**：它保留告警、绑定精确版本，只适合「最后一档」。

### 5.4 Mend Developer Portal 免费版实测（2026-12-14）

Mend 免费版可用面实测（2026-12-14）：仅 **Dependency Updates (Renovate)** 为 Interactive；
**SCA / SAST / IaC 均 Unavailable**。与本仓工具组合的关系：**Dependabot（发现）+ OSV-Scanner
（独立扫描）+ Renovate（修复自动化）三层互补，不重叠**。

## 6. 未核实 / 存疑

1. **auto-triage 规则的键名与语义**来自 2026-08 的第三方实测，官方文档未发布正式语法；本仓
   建规则时应先用 1-2 条试跑，确认 `ghsa_id` 重复键的 OR 语义与 40 条命中数吻合。
2. **`dismissed_reason` 为 null** 只在本仓 #280 / #177 / #159 三条实测过；其他告警形态
   （如 malware）未验证。
3. **2026-12-08「一年无活动自动暂停 alerts」**的生效判据（何谓「活动」）官方 changelog 未给
   细节，对本仓（活跃）无影响，仅记录。
4. **Renovate 的 `pnpmDedupe`** 在官方配置页有选项条目，但页面未给出详细 caveat；大仓实例
   （vite / vue-core）在用的证据比文档说明更充分。
5. **`@weapp-vite/miniprogram-automator` 的 API 兼容度**只有 npm 描述与依赖面证据，没有第三方
   迁移报告；D6 必须用现有 e2e 用例回归，不能只看描述。
6. **Taro 独立工具锁的公开先例缺失**（无大仓把 taro-cli 整体搬出主锁的案例）；D8 必须先出
   设计 spike，不能直接照抄 automator 式替换。

## 相关文档

- [依赖安全长期治理计划](../plans/dependency-security-longterm-plan.md)——本篇的落地批次骨架
  （D1-D8），2026-12-08 批准。
- [依赖安全整改计划](../plans/dependency-security-remediation-plan.md)——上一轮清账（207 → 41），
  已实施；本篇的基线来自它的完成态。
- [依赖安全治理：三档处置、门禁与对账](../monorepo/dependency-security.md)——判据、G1-G4 门禁、
  GitHub 对账 SOP 的现行真源。
- [pnpm Catalog](../monorepo/pnpm-catalog.md) 与
  [pnpm-workspace.yaml 详解](../monorepo/pnpm-workspace-config.md)——catalog / overrides /
  auditConfig 的机制说明。

## 引用来源

### 官方

- GitHub：auto-triage rules [概念](https://docs.github.com/en/code-security/concepts/supply-chain-security/dependabot-auto-triage-rules) ·
  [how-to](https://docs.github.com/en/code-security/dependabot/dependabot-alert-rules/customizing-alert-rules-to-prioritize-dependabot-alerts) ·
  [2024-06-26 GA](https://github.blog/changelog/2024-06-26-dependabot-auto-triage-rules-are-generally-available)
- GitHub：alerts [REST](https://docs.github.com/en/rest/dependabot/alerts) ·
  [webhook 事件](https://docs.github.com/en/webhooks/webhook-events-and-payloads#dependabot_alert) ·
  [audit log 事件](https://docs.github.com/en/enterprise-cloud@latest/admin/monitoring-activity-in-your-enterprise/reviewing-audit-logs-for-your-enterprise/audit-log-events-for-your-enterprise) ·
  [delegated dismissal](https://docs.github.com/en/code-security/concepts/security-at-scale/delegated-alert-dismissal)
- GitHub：security updates [配置](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/configure-security-updates) ·
  [概念](https://docs.github.com/en/code-security/concepts/supply-chain-security/dependabot-security-updates)
- Renovate：[vulnerabilityAlerts](https://docs.renovatebot.com/configuration-options/#vulnerabilityalerts) ·
  [lockFileMaintenance](https://docs.renovatebot.com/configuration-options/#lockfilemaintenance) ·
  [npm manager（catalog / overrides depType）](https://docs.renovatebot.com/modules/manager/npm/)
- pnpm：[patch](https://pnpm.io/cli/patch) · [dedupe](https://pnpm.io/cli/dedupe) ·
  [pnx](https://pnpm.io/cli/pnx) · [audit](https://pnpm.io/cli/audit) · [sbom](https://pnpm.io/cli/sbom) ·
  [deploy](https://pnpm.io/cli/deploy) · [workspaces](https://pnpm.io/workspaces#sharedworkspacelockfile) ·
  [pnpm 11](https://pnpm.io/blog/releases/11.0) · [pnpm 12.6](https://pnpm.io/blog/releases/12.6)
- OSV：[configuration](https://google.github.io/osv-scanner/configuration/) ·
  [supported lockfiles](https://github.com/google/osv-scanner/blob/main/docs/supported_languages_and_lockfiles.md) ·
  [v2.0.0](https://github.com/google/osv-scanner/releases/tag/v2.0.0)
- OpenVEX：[spec](https://github.com/openvex/spec)

### 社区 / 第三方

- auto-triage 实测：[DevelopersIO（2026-08）](https://dev.classmethod.jp/articles/dependabot-auto-triage-rules-sandbox-test/)
- dependabot-core：[#12244](https://github.com/dependabot/dependabot-core/issues/12244) ·
  [#14339](https://github.com/dependabot/dependabot-core/issues/14339) ·
  [#15170](https://github.com/dependabot/dependabot-core/issues/15170) ·
  [#15904](https://github.com/dependabot/dependabot-core/issues/15904)
- overrides 被改写案例：[Fission-AI/OpenSpec #1812](https://github.com/Fission-AI/OpenSpec/issues/1812)
- pnpm dlx 策略继承：[PR #18075](https://github.com/pnpm/pnpm/pull/18075) ·
  [PR #18270](https://github.com/pnpm/pnpm/pull/18270)
- pnpm patch 安全：[GHSA-rxhj-4m44-96r4](https://github.com/advisories/GHSA-rxhj-4m44-96r4) ·
  [npm RFC 0053](https://github.com/npm/rfcs/blob/main/implemented/0053-native-dependency-patching.md)
- patch / 多锁实践：[OpenDigitalProductFactory](https://github.com/OpenDigitalProductFactory/opendigitalproductfactory/blob/23ab55d11ce5e8716a5b6ad9b479603b1d3d17cc/docs/architecture/dependency-reduction-routine.md) ·
  [Safeguard patch 指南](https://safeguard.sh/resources/blog/pnpm-patch-fix-a-dependency-that-has-no-fixed-release)
- 大仓 Renovate 配置：[vite](https://github.com/vitejs/vite/blob/main/.github/renovate.json5) ·
  [vue-core](https://github.com/vuejs/core/blob/main/.github/renovate.json5) ·
  [astro](https://github.com/withastro/astro/blob/main/.github/renovate.json5) ·
  [nuxt](https://github.com/nuxt/nuxt/blob/main/renovate.json)
- 可达性：[Snyk](https://docs.snyk.io/scan-fix-and-prevent/fix/prioritize-issues-for-fixing/reachability-analysis) ·
  [Endor](https://docs.endorlabs.com/scan/sca/reachability-analysis/index) ·
  [Semgrep](https://docs.semgrep.dev/languages/javascript) ·
  [Socket](https://docs.socket.dev/docs/reachability-results.md)
- 死链包：[download-git-repo](https://www.npmjs.com/package/download-git-repo) ·
  [decompress advisory](https://github.com/advisories/GHSA-mp2f-45pm-3cg9) ·
  [git-clone advisory](https://github.com/advisories/GHSA-8jmw-wjr8-2x66) ·
  [@xhmikosr/downloader](https://www.npmjs.com/package/@xhmikosr/downloader) ·
  [giget](https://www.npmjs.com/package/giget) ·
  [miniprogram-automator](https://www.npmjs.com/package/miniprogram-automator) ·
  [@weapp-vite/miniprogram-automator](https://www.npmjs.com/package/@weapp-vite/miniprogram-automator)
