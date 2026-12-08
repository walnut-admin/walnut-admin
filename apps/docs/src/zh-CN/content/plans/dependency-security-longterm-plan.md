# 依赖安全长期治理计划（D1-D8）

> 状态：**已批准（2026-12-08），分批实施中**。前置 = 上一轮整改
> （[dependency-security-remediation-plan.md](./dependency-security-remediation-plan.md)，已实施）。
>
> **定位**：把 [依赖安全治理调研](../industry-research/dependency-security-governance-research.md)
> 的结论落成**批次骨架**：每批做什么、按什么顺序、验收是什么。「为什么」在调研篇，本篇只写
> 「做什么、怎么验」；逐步操作手册不在本篇。
>
> **读者**：执行各批次的 agent 与评审的仓库所有者。
>
> **口径**：批次表的状态列在每批合并时更新（本表初值全部「未开始」；D1 的交付物即本文档与调研篇）。
> 读数一律带日期，判据写「以什么为准」——包数以 `pnpm-workspace.yaml` 的 `packages` 为准，门禁段以
> `tooling/scripts/src/ci/prepush.ts` 的表为准。**尚未存在的路径在正文里不写成反引号引用**
> （`lint:docs-refs` 会把反引号里以顶层目录开头、带扩展名的 token 当真实路径查）。

## 0. 背景与定位

### 0.1 上一轮清账后的完成态（2026-12-08 看板读数）

上一轮整改把 Dependabot 的 open 告警从 207 条收到 **41 条**，构成已经完全变了：

| 桶                        | 读数 | 说明                                                              |
| ------------------------- | ---- | ----------------------------------------------------------------- |
| 命中 `auditConfig` 登记面 | 40   | pnpm 侧已按判据 ①②③ 接受；GitHub 不认这本账，所以继续开着         |
| 命中 audit 快照           | 1    | hbs / GHSA-7f5c——真实可达、上游 `patched_versions` 为 null 的欠账 |
| 新增欠账                  | 0    | 两边都不在的告警当前没有                                          |

即：**41 条没有一条是新洞**，问题从「清账」变成了「记账与根因」。

### 0.2 三条结构性问题

1. **死链上游树**：告警集中在两棵升 catalog 修不掉的树上——Taro CLI 链
   （`taro init` 模板下载：download-git-repo → download@7 → got@8 → decompress@4，
   critical 且上游无补丁；git-clone 无 first patched）与 automator 链
   （miniprogram-automator → jimp@0.6.8 → mkdirp@0.5.1 → minimist@0.0.8）。
2. **登记面在 GitHub 看板无结构化投影**：`pnpm audit` 认 `auditConfig`，Dependabot 不认；
   季度对账靠人读输出再逐条 dismiss，没有平台层承接，也没有「规则活过登记簿」的漂移检测。
3. **依赖升级仍是纯人工批次**：没有 version-update 自动化（上一轮的有意取舍，见治理页 G4）；
   catalog 升级、override 退役、lockfile 维护全靠人记得做。

### 0.3 与其它文档的边界

- 判据与门禁的现行真源是 [dependency-security.md](../monorepo/dependency-security.md)
  （三档处置 / G1-G4 / 对账 SOP）——本计划不重写判据，只加批次。
- 机制与业界对照在调研篇；本计划只引用结论，不复制论证。
- 上一轮整改篇是历史基线（已实施），其读数只作对照，不再维护。

## 1. 决策记录（维护者 2026-12-08 拍板）

| 编号 | 决策                        | 内容                                                                                                                                                                                                      | 依据（调研篇）                                |
| ---- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| ①    | Taro 工具链走**独立工具锁** | 不试图在主锁内把 Taro CLI 的死链修干净：`@tarojs/cli` 已是最新版（catalog 4.3.3），问题在 CLI 边角依赖（download-git-repo 链）与 wds4 工程债；把 Taro 树移到独立 lockfile、单独扫描、单独接受             | §3.5-A、§3.2；无大仓先例 ⇒ D8 先出设计 spike  |
| ②    | **引入 Renovate**           | 用 `vulnerabilityAlerts` + 周度 `lockFileMaintenance` + `pnpmDedupe` 接住安全 PR 与锁维护；**必须冻结 overrides depType**（`pnpm-workspace.overrides` 设 `enabled: false`），否则安全钉会被常规 bump 顶掉 | §2.3；overrides 被升级/丢弃的实证             |
| ③    | **引入 osv-scanner**        | 用 Google 开源 CLI 在本地跑 OSV.dev 免费公共库，作为 `pnpm audit` 之外的第二权威；**无云端付费**；`[[IgnoredVulns]]` 的 reason + 到期镜像 `auditConfig`，另出 SBOM 制品面                                 | §3.4；OSV 无快照棘轮 ⇒ `audit:check` 语义不变 |

三条决策的共同前提：**接受登记的真源仍是 `auditConfig` + audit 快照**，Renovate / auto-triage /
osv-scanner 都是投影或第二权威，不替代 G1 的「只减不增」。

## 2. 批次表

> 排序原则：先文档 → 先把账投影出去（D2）→ 低风险门禁（D3）→ 自动化（D4/D5）→ 根因（D6/D7/D8）。
> 每批独立提交、独立可回退；跨包的批次（D8）先 spike 后实施。

| 批次 | 范围                          | 动作                                                                                                                                                                                                                                                                                                                                                                       | 验收                                                                                                                                                                             | 状态                                                                                                                                        |
| ---- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| D1   | 文档（本批）                  | 新增调研篇与计划篇；侧边栏登记两篇；互链到上一轮整改篇与治理页                                                                                                                                                                                                                                                                                                             | `pnpm walnut lint:docs-refs` / `lint:doc-ts` / `lint:doc-budget` / `format:check` 全绿；`pnpm build:docs` 无死链                                                                 | 未开始                                                                                                                                      |
| D2   | `security:reconcile` 三向对账 | 在现有只读对账上增加 `state=auto_dismissed` 的拉取与比较：`open` + `auto_dismissed` vs `auditConfig` vs audit 快照；输出「登记未投影 / 投影超登记 / 新增欠账」三张差集。同时生成 auto-triage 规则内容：按 `ghsa_id` 聚合登记簿全部 GHSA（**快照残余排除**）、每条带 auditConfig 指针；规则本身只能网页 UI 建，工具只负责生成与**漂移检测**（注册表变更 → 期待规则集 diff） | 单测覆盖三向差集与规则文本生成；对当前看板跑一次，输出与人工核对一致；快照残余不在生成的规则内容里                                                                               | 未开始                                                                                                                                      |
| D3   | dedupe 门禁 + audit 键名迁移  | `pnpm dedupe --check` 进 `prepush.ts` 门禁表与 CI（在 frozen install 之后）；加「重复预算」（resolved components / duplicated names / excess instances / multi-major names 统计，增长即红）。`auditConfig.ignoreGhsas` 迁到 pnpm 12 的 `audit.ignore`，同时开 `audit.ignorePrune: true`                                                                                    | 本地与 CI 各跑一次：注入一个可去重项 → 红；回退 → 绿；`pnpm audit` 的 ignore 条目与迁移前一致（迁移不改语义）                                                                    | 未开始                                                                                                                                      |
| D4   | Renovate 引入                 | `.github/renovate.json`：`vulnerabilityAlerts`（读 Dependabot alerts，插队式安全 PR）、`lockFileMaintenance`（周批）、`postUpdateOptions: ["pnpmDedupe"]`、`minimumReleaseAge` 与仓库 24h 龄期对齐、`schedule` 避开工作日高峰；`packageRules` 对 `pnpm-workspace.overrides` 设 `enabled: false`（安全钉冻结）。GitHub App 安装是维护者网页操作（§4）                       | 配置用 `renovate-config-validator` 校验通过；首轮 dry-run（`renovate --dry-run`）输出的 PR 计划里**没有** override 条目；lockfile maintenance PR 走通一次后合并                  | 已实施（配置落地；App 安装待维护者）                                                                                                        |
| D5   | osv-scanner 集成              | bin 接入（本地 binary 或 action，**实施时先调研安装通道**）；根 `osv-scanner.toml` 的 `[[IgnoredVulns]]` 与 `auditConfig` 一一镜像（id + reason + `effectiveUntil`，到期日与季度复核对齐）；`pnpm sbom --sbom-format cyclonedx --prod` 作为制品面（发版资产或 CI artifact）                                                                                                | 扫 `pnpm-lock.yaml` 的结果与 `pnpm audit` 的差集可解释（OSV 多出的 CVE 别名 / 少掉的非 npm 源）；过期条目自动重新报红；SBOM 能被 OSV 反向读取                                    | 已实施（`--emit-osv-config` 投影 + CI weekly + `osv:scan` + SBOM 脚本；钉 v2.7.1；含 1 条 OSV 数据质量例外）                                |
| D6   | automator 替换                | `miniprogram-automator` → `@weapp-vite/miniprogram-automator`（杀 jimp@0.6.8 / minimist / phin 链）。注意 **ESM-only** 与仍在用本机微信开发者工具的前提；迁移现有 e2e 用例的 import 与启动参数                                                                                                                                                                             | `apps/miniapp/test/weapp.e2e.spec.ts` 全部用例回归；`pnpm -C apps/miniapp why jimp` 零命中；audit 不再出现该链的 (包, GHSA)                                                      | 已实施（1.4.0；jimp/phin/minimist 链已从锁文件消失；e2e 待本机开发者工具环境回归）                                                          |
| D7   | hbs 处置                      | 两条路评估后二选一：① `pnpm patch` 打 GHSA-7f5c 的最小补丁（保留快照行，补丁绑定精确版本）；② 移除 `main.ts` 的 `setViewEngine('hbs')`，邮件模板直用树内 `handlebars`（4.7.10，CVE 全补）。代码级改动，单独提交                                                                                                                                                            | 真实邮件渲染一封（模板发现 + 变量替换 + 发送）+ server 单测全绿；若打补丁则 `pnpm audit` 仍保留该条并在快照 reason 里改口径                                                      | 已实施（路线 A′：实查邮件本就不经 hbs，唯一使用点是 OAuth 静态结果页；改为静态 HTML 常量后整体移除视图引擎与依赖，audit/快照/OSV 三处清零） |
| D8   | Taro 独立工具锁（先 spike）   | **先出设计 spike**：独立根放在 workspace `packages` glob **之外**、独立 `package.json` + 独立 lockfile、自己的 overrides 安全下限、per-root 扫描（每个锁根都进 audit / OSV / SBOM）、CI 单独 install 与编排。spike 结论评审通过后再实施                                                                                                                                    | spike：给出锁根清单、每个 root 的扫描与门禁接入点、CI 分钟数与缓存策略、回退方案；实施：主锁不再含 Taro CLI 树，per-root 扫描覆盖全部锁根，miniapp build 与 `taro init` 冒烟通过 | 未开始                                                                                                                                      |

**批次依赖**：D2 生成的规则内容依赖 D1 的文档口径；D3 的 dedupe 预算是 D4 `pnpmDedupe` 的对照基线；
D5 的 `effectiveUntil` 与 D2/D3 的季度复核节律对齐；D8 的 per-root 扫描要把 D5 的 OSV 与 D3 的
dedupe 一起接进去，所以排在最后。

## 3. 验收与看板预期

1. **看板收敛**：auto-triage 规则上线后，Dependabot open 的预期构成 = **新增欠账**
   （hbs 已随 D7 清零）。
   规则回溯会把 40 条登记项转为 `state=auto_dismissed`；将来同通告 `reintroduced` 会被规则接住，
   新增欠账仍以 open 出现（规则只覆盖 `auditConfig` 里的 GHSA，不覆盖新 ID）。
2. **`audit:check` 语义不变**：G1 仍是「当前命中 ⊆ 快照」的只减不增棘轮；D3 的键名迁移只换
   `auditConfig.ignoreGhsas` → `audit.ignore`，**不改变 ignore 集合**；快照条目仍每条带 reason 指针。
3. **三向对账绿**：`open` + `auto_dismissed` 的并集与 `auditConfig` ∪ 快照一致；任何「登记未投影」
   （该 dismiss 却没 dismiss）或「投影超登记」（规则压着登记簿已删的 GHSA）都在下一次对账暴露。
4. **根因收口可量**：D6 后 automator 链的 (包, GHSA) 从 audit 与 OSV 两处同时消失；D7 后 hbs
   已从快照、audit 与 OSV 三处消失（OAuth 静态结果页替代 `@Render`，视图引擎与依赖整体移除；
   邮件链路本就不经 hbs）；D8 后主锁不再包含 Taro CLI 树，per-root 扫描覆盖所有锁根。
5. **不变量**：所有批次不得放宽既有判据（判据 ①②③ 与「真实可达不许登记」）；新增登记仍走治理页
   决策树；Renovate / auto-triage / osv-scanner 任一失效时，`audit:check` 仍能独立拦住新增欠账。

## 4. 待维护者操作清单

> 两件只能网页点、不能由 agent 代劳的事；其余批次全部是仓库内文件改动。

1. **建 auto-triage 规则**（D2 之后）：repo Settings → Code security → Dependabot alert rules →
   新建规则；内容用 D2 工具生成的 `ghsa_id` 列表（重复键 = OR），动作 Dismiss → indefinitely，
   规则名带审计指针（如 `auditConfig accepted (see pnpm-workspace.yaml#auditConfig)`）。
   注意事项：**快照残余不包含在规则里**（真实欠账要保持 open；D7 后快照为空，生成器仍会
   自动排除任何快照 GHSA）；**每仓 10 条上限**，按 GHSA 聚合只需一条；
   **编辑规则不重评**，改清单要删了重建；建完用 `state=auto_dismissed` 核对命中数。
2. **安装 Renovate GitHub App**（D4 配置已落地，App 待安装）：在 Renovate 的 GitHub App 页面
   授权本仓库（只需 read 权限与 PR 写权限），确认它读到 `.github/renovate.json` 后先跑 dry-run；
   首轮 PR 里若出现任何
   override 条目，说明冻结规则没生效，先修配置再合并。

## 5. 风险与边界

- **规则不可导出**：auto-triage 规则没有 API / IaC，真源必须留在 `auditConfig`；D2 的漂移检测是
  唯一防止「规则与登记簿分叉」的机制，不能省。
- **Renovate 会动 overrides**：`pnpm-workspace.overrides` 是合法 depType，冻结规则写错一个键就
  可能让安全钉被升级跨线——D4 的验收以 dry-run 输出为准，不以配置文件看起来对为准。
- **patch 不消账**：D7 评估后选了「移除」而非 `pnpm patch`；若将来对某个真实欠账选 patch，
  告警仍须留在 audit 输出与快照里 —— 这是刻意保留的可见性，不许为了「看板干净」把它转成 ignore。
- **独立锁不是隐身衣**：D8 把 Taro 树移出主锁后，风险仍在，只是爆炸半径变小；per-root 扫描必须
  真的覆盖每个锁根，否则等于把风险藏起来。
- **计数会腐烂**：本篇只保留 2026-12-08 的背景读数；实施后以门禁输出与看板为准，不在常驻文件里
  抄读数。
