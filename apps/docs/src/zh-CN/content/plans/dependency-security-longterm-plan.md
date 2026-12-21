---
docType: plan
owner: lead
---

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

| 编号 | 决策                            | 内容                                                                                                                                                                                                      | 依据（调研篇）                                      |
| ---- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| ①    | ~~Taro 工具链走**独立工具锁**~~ | **已作废（2026-12-08）：弃 Taro 转 weapp-vite，理由 = 生态与 DX；Taro 树随迁移整体退场**，不再需要「把死链关进第二本锁」。原方案留作历史：把 Taro 树移到独立 lockfile、单独扫描、单独接受                 | §3.5-A、§3.2；无大仓先例 ⇒ 原计划 D8 先出设计 spike |
| ②    | **引入 Renovate**               | 用 `vulnerabilityAlerts` + 周度 `lockFileMaintenance` + `pnpmDedupe` 接住安全 PR 与锁维护；**必须冻结 overrides depType**（`pnpm-workspace.overrides` 设 `enabled: false`），否则安全钉会被常规 bump 顶掉 | §2.3；overrides 被升级/丢弃的实证                   |
| ③    | **引入 osv-scanner**            | 用 Google 开源 CLI 在本地跑 OSV.dev 免费公共库，作为 `pnpm audit` 之外的第二权威；**无云端付费**；`[[IgnoredVulns]]` 的 reason + 到期镜像 `auditConfig`，另出 SBOM 制品面                                 | §3.4；OSV 无快照棘轮 ⇒ `audit:check` 语义不变       |

三条决策的共同前提：**接受登记的真源仍是 `auditConfig` + audit 快照**，Renovate / auto-triage /
osv-scanner 都是投影或第二权威，不替代 G1 的「只减不增」。

## 2. 批次表

> 排序原则：先文档 → 先把账投影出去（D2）→ 低风险门禁（D3）→ 自动化（D4/D5）→ 根因（D6/D7/D8）。
> 每批独立提交、独立可回退；跨包的批次（D8）先 spike 后实施。

| 批次 | 范围                            | 动作                                                                                                                                                                                                                                                                                                                                                                       | 验收                                                                                                                                                                          | 状态                                                                                                                                                |
| ---- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1   | 文档（本批）                    | 新增调研篇与计划篇；侧边栏登记两篇；互链到上一轮整改篇与治理页                                                                                                                                                                                                                                                                                                             | `pnpm walnut lint:docs-refs` / `lint:doc-ts` / `lint:doc-budget` / `format:check` 全绿；`pnpm walnut build:docs` 无死链                                                       | 已实施（调研篇、计划篇与治理页互链已落地）                                                                                                          |
| D2   | `security:reconcile` 三向对账   | 在现有只读对账上增加 `state=auto_dismissed` 的拉取与比较：`open` + `auto_dismissed` vs `auditConfig` vs audit 快照；输出「登记未投影 / 投影超登记 / 新增欠账」三张差集。同时生成 auto-triage 规则内容：按 `ghsa_id` 聚合登记簿全部 GHSA（**快照残余排除**）、每条带 auditConfig 指针；规则本身只能网页 UI 建，工具只负责生成与**漂移检测**（注册表变更 → 期待规则集 diff） | 单测覆盖三向差集与规则文本生成；对当前看板跑一次，输出与人工核对一致；快照残余不在生成的规则内容里                                                                            | 已实施（`security:reconcile` 三向对账 + `--emit-triage-rule` 漂移检测；`dependabot-triage-rule.txt` 已进仓锁步）                                    |
| D3   | dedupe 门禁 + audit 键名迁移    | `pnpm dedupe --check` 进 `prepush.ts` 门禁表与 CI（在 frozen install 之后）；加「重复预算」（resolved components / duplicated names / excess instances / multi-major names 统计，增长即红）。`auditConfig.ignoreGhsas` 迁到 pnpm 12 的 `audit.ignore`，同时开 `audit.ignorePrune: true`                                                                                    | 本地与 CI 各跑一次：注入一个可去重项 → 红；回退 → 绿；`pnpm audit` 的 ignore 条目与迁移前一致（迁移不改语义）                                                                 | 已实施（`dedupe:check` 进入 prepush 与 CI；`audit.ignore` 迁移 + `ignorePrune`）                                                                    |
| D4   | Renovate 引入                   | `.github/renovate.json`：`vulnerabilityAlerts`（读 Dependabot alerts，插队式安全 PR）、`lockFileMaintenance`（周批）、`postUpdateOptions: ["pnpmDedupe"]`、`minimumReleaseAge` 与仓库 24h 龄期对齐、`schedule` 避开工作日高峰；`packageRules` 对 `pnpm-workspace.overrides` 设 `enabled: false`（安全钉冻结）。GitHub App 安装是维护者网页操作（§4）                       | 配置用 `renovate-config-validator` 校验通过；首轮 dry-run（`renovate --dry-run`）输出的 PR 计划里**没有** override 条目；lockfile maintenance PR 走通一次后合并               | 已实施（配置落地；2026-12-14 已完成 Mend Developer Portal 配置）                                                                                    |
| D5   | osv-scanner 集成                | bin 接入（本地 binary 或 action，**实施时先调研安装通道**）；根 `osv-scanner.toml` 的 `[[IgnoredVulns]]` 与 `auditConfig` 一一镜像（id + reason + `effectiveUntil`，到期日与季度复核对齐）；`pnpm sbom --sbom-format cyclonedx --prod` 作为制品面（发版资产或 CI artifact）                                                                                                | 扫 `pnpm-lock.yaml` 的结果与 `pnpm audit` 的差集可解释（OSV 多出的 CVE 别名 / 少掉的非 npm 源）；过期条目自动重新报红；SBOM 能被 OSV 反向读取                                 | 已实施（`--emit-osv-config` 投影 + CI weekly + `osv:scan` + SBOM 脚本；钉 v2.7.1；含 1 条 OSV 数据质量例外）                                        |
| D6   | automator 替换                  | `miniprogram-automator` → `@weapp-vite/miniprogram-automator`（杀 jimp@0.6.8 / minimist / phin 链）。注意 **ESM-only** 与仍在用本机微信开发者工具的前提；迁移现有 e2e 用例的 import 与启动参数                                                                                                                                                                             | `apps/miniapp/test/weapp.e2e.spec.ts` 全部用例回归；`pnpm -C apps/miniapp why jimp` 零命中；audit 不再出现该链的 (包, GHSA)                                                   | 已实施（1.5.8；jimp/phin/minimist 链已从锁文件消失；e2e 待本机开发者工具环境回归）                                                                  |
| D7   | hbs 处置                        | 两条路评估后二选一：① `pnpm patch` 打 GHSA-7f5c 的最小补丁（保留快照行，补丁绑定精确版本）；② 移除 `main.ts` 的 `setViewEngine('hbs')`，邮件模板直用树内 `handlebars`（4.7.10，CVE 全补）。代码级改动，单独提交                                                                                                                                                            | 真实邮件渲染一封（模板发现 + 变量替换 + 发送）+ server 单测全绿；若打补丁则 `pnpm audit` 仍保留该条并在快照 reason 里改口径                                                   | 已实施（路线 A′：实查邮件本就不经 hbs，唯一使用点是 OAuth 静态结果页；改为静态 HTML 常量后整体移除视图引擎与依赖，audit/快照/OSV 三处清零）         |
| D8   | ~~Taro 独立工具锁（先 spike）~~ | **已作废**（弃 Taro 转 weapp-vite，理由：生态与 DX；Taro 树随迁移整体退场），原方案留作历史：独立根放在 workspace `packages` glob **之外**、独立 `package.json` + 独立 lockfile、自己的 overrides 安全下限、per-root 扫描（每个锁根都进 audit / OSV / SBOM）、CI 单独 install 与编排。spike 结论评审通过后再实施                                                           | spike：给出锁根清单、每个 root 的扫描与门禁接入点、CI 分钟数与缓存策略、回退方案；实施：主锁不再含 Taro CLI 树，per-root 扫描覆盖全部锁根，miniapp build 与 `test:weapp` 回归 | 已作废（弃 Taro 转 weapp-vite，理由：生态与 DX；Taro 树随迁移整体退场）；Taro 退场清理已随 weapp-vite 迁移 Batch 5（2026-12-10）完成并验收，见 §4.3 |

**批次依赖**：D2 生成的规则内容依赖 D1 的文档口径；D3 的 dedupe 预算是 D4 `pnpmDedupe` 的对照基线；
D5 的 `effectiveUntil` 与 D2/D3 的季度复核节律对齐。D8 已随 Taro 退场作废（改由 weapp-vite 迁移
一次性清主锁），不再需要「per-root 扫描接 D5/D3」这条依赖。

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
   邮件链路本就不经 hbs）；D8 已作废（弃 Taro 转 weapp-vite），Taro 树随迁移整体退场，
   清理面以 §4.3 为准，不再有「per-root 扫描」。
5. **不变量**：所有批次不得放宽既有判据（判据 ①②③ 与「真实可达不许登记」）；新增登记仍走治理页
   决策树；Renovate / auto-triage / osv-scanner 任一失效时，`audit:check` 仍能独立拦住新增欠账。

## 4. 待维护者操作清单

> 前两件只能网页点、不能由 agent 代劳；第三件（weapp-vite 迁移）是代码/锁文件改动，交给执行迁移的
> agent，但**验收必须由维护者拍板**。

### 4.1 建 auto-triage 规则（D2 之后）

repo Settings → Code security → Dependabot alert rules → 新建规则；内容用仓库里
`tooling/scripts/src/ci/dependabot-triage-rule.txt`（`pnpm walnut security:reconcile
--emit-triage-rule` 生成、进仓并锁步）的 `ghsa_id` 列表（重复键 = OR），动作
Dismiss → indefinitely，规则名照抄文件头（`auditConfig accepted (see
pnpm-workspace.yaml#audit.ignore)`，`auditConfig` 是登记簿历史称呼）。

注意事项：**快照残余不包含在规则里**（真实欠账要保持 open；D7 后快照为空，生成器仍会
自动排除任何快照 GHSA）；**每仓 10 条上限**，按 GHSA 聚合只需一条；
**编辑规则不重评**，改清单要删了重建；建完用 `state=auto_dismissed` 核对命中数。

### 4.2 安装 Renovate（2026-12-14 已通过 Mend Developer Portal 完成配置）

**状态（2026-12-14）**：已配置，走 Mend Developer Portal（`developer.mend.io`，Renovate 托管版），
免费 Community 计划；Renovate 版本 `45.34.3`、plan: Community (Free)。

**引擎面（免费版）**：

- **Dependency Updates (Renovate) = Interactive**（原为 Silent，已关闭）—— 免费版唯一可用引擎；
- **Code Security (SAST) / Dependency Security (SCA) / Infrastructure as Code (IaC) = Unavailable**
  —— 付费 Mend 产品，免费版不提供，因此不替代 OSV-Scanner（两者互补，见治理页 §3 G4 说明）。

**Repo Settings → Dependencies 已保存**：Dependency Updates ON、Silent mode OFF、Automated PRs ON、
Require config file ON、Create onboarding PRs OFF。`Require config file: ON` 读取仓库内
`.github/renovate.json`（配置真源不变；`pnpm-workspace.overrides` 冻结规则仍生效）。

**生效结果**：Renovate 已创建 **Dependency Dashboard issue** 与一个安全 PR（`chore(deps): update
dependency sharp to v0.35.5 [security]`，catalog sharp 0.34.5→0.35.5）；其余非 major 合并组与
major 更新按 `schedule:weekly` 处于 Awaiting Schedule（Dashboard 里可勾选提前创建）。

**术语澄清**：Renovate 不是手机 App，是 **GitHub App** —— GitHub 平台上的机器人集成，在 PR 里以
`renovate[bot]` 出现；没有命令行安装步骤，也不需要本地常驻进程。配置真源仍是
`.github/renovate.json`，Dependency Dashboard 作为 GitHub 侧可见面。

### 4.3 Taro 退场清理清单（weapp-vite 迁移）

> **决策**（2026-12-08）：弃 Taro 转 weapp-vite，理由 = 生态与 DX。D8（Taro 独立工具锁）随之
> 作废 —— Taro 树整体退场，「把死链关进第二本锁」的问题自然消失。本节是迁移 PR 的验收面：
> **每删一项都要重跑对应门禁**，不是许愿单。
>
> **证据口径**：`pnpm -C apps/miniapp why <pkg>` 逐个核 + `pnpm-lock.yaml` 可达性（2026-12-08
> 锁；「只从 apps/miniapp 可达」= 删掉 miniapp importer 后该 name@version 不再被任何 importer
> 需要）。包数不写死，重算方法就是这两个命令。
>
> **状态（2026-12-10）**：已实施并验收。主锁、catalog、overrides、安装策略、`audit.ignore`、
> knip 与 `.gitignore` 中的 Taro 痕迹已清零；`osv-scanner.toml` / `dependabot-triage-rule.txt`
> 已由 `security:reconcile` 再生；`pnpm -C apps/miniapp why` 对 `@tarojs/taro` /
> `webpack-dev-server` / `decompress` / `git-clone` 零命中；miniapp 的 build / test /
> `test:runtime` 与 `pnpm prepush` 全绿。①–⑥ 保留为验收判据与证据口径，后续复评按本节命令重跑。
>
> **复核补记（2026-12-10）**：`GHSA-3g3m-2fjr-6pw4` 随 Taro 退场已无命中（glob 只剩
> 7.2.3 / 14.0.7），已从登记簿删除；`audit.ignore` / `osv-scanner.toml` / auto-triage 规则
> 均为 24 条。16 条 Taro 期 Dependabot open 告警将在合并后由 Dependabot 重扫自动转 fixed；
> 保留条目的 auto-triage 规则按 24 条重建。

#### ① 主锁将消失的包族

**A. `@tarojs/*` 全族**（31 个 name@version，全部只从 miniapp 可达）：`@tarojs/api`、
`@tarojs/binding`（+ darwin-arm64 / darwin-x64 / linux-arm64-gnu / linux-x64-gnu /
win32-x64-msvc 五个平台包）、`@tarojs/cli`、`@tarojs/components`、`@tarojs/helper`、
`@tarojs/plugin-doctor`（+ 10 个平台包）、`@tarojs/plugin-framework-vue3`、
`@tarojs/plugin-platform-weapp`、`@tarojs/runner-utils`、`@tarojs/runtime`、`@tarojs/service`、
`@tarojs/shared`、`@tarojs/taro`、`@tarojs/taro-loader`、`@tarojs/webpack5-prebundle`、
`@tarojs/webpack5-runner`。

**B. wds4 / wdm 链**：`webpack-dev-server@4.15.2`、`webpack-dev-middleware@5.3.4` 及其专属传递树
—— `bonjour-service`、`default-gateway`、`selfsigned`、`spdy`、`spdy-transport`、`sockjs`、
`serve-index`、`connect-history-api-fallback`、`http-proxy-middleware`、`faye-websocket`、
`websocket-driver`、`websocket-extensions`、`handle-thing`、`hpack.js`、`http-deceiver`、
`http-parser-js`、`obuf`、`select-hose`、`wbuf`、`multicast-dns`、`dns-packet`、`thunky`、
`p-retry`、`memfs`、`fs-monkey`、`ansi-html-community`、`batch`、`express@4.22.3`（wds 自带副本；
server 的 `express@5.3.0` 不受影响）。

**C. download / decompress / git-clone 链**：`download-git-repo@3.0.2` → `download@7.1.0` →
`decompress@4.2.1`（+ `decompress-tar` / `decompress-tarbz2` / `decompress-targz` /
`decompress-unzip` / `decompress-response`）；`git-clone@0.1.0`；`got@8.3.2` / `got@9.6.0`；
`http-cache-semantics@3.8.1` → `cacheable-request@2.1.4`；以及 `archive-type`、`caw`、
`content-disposition`、`file-type`、`filenamify`、`filename-reserved-regex`、`from2`、
`get-proxy`、`into-stream`、`is-natural-number`、`is-object`、`isurl`、`npm-conf`、`seek-bzip`、
`sort-keys`、`strip-dirs`、`strip-outer`、`tar-stream`、`to-buffer`、`trim-repeated`、`bl`、
`buffer-alloc`、`buffer-alloc-unsafe`、`buffer-fill`、`fs-constants`、`decode-uri-component`、
`query-string@5`、`strict-uri-encode`、`prepend-http`、`url-parse-lax`、`url-to-options`、
`lowercase-keys`、`p-cancelable`、`p-event`、`p-timeout`、`p-finally`、`p-is-promise`、
`is-retry-allowed`、`timed-out`、`responselike`、`keyv`、`json-buffer`、`@szmarczak/http-timer`、
`duplexer3`、`clone-response`、`defer-to-connect`、`normalize-url`、`has-symbol-support-x`、
`has-to-string-tag-x`、`latest-version`、`package-json@6`、`registry-auth-token`、`registry-url`、
`tunnel-agent`、`pinkie`、`pinkie-promise`、`pify`、`escape-string-regexp`、`is-plain-obj`。

**D. `@tarojs/cli` / runner 拉进来的广谱构建链**：

- CLI 侧：`adm-zip@0.6.1`、`@swc/core@1.3.96`（+ 平台包）、`@swc/register`、`eslint@8.41.0`
  （Taro CLI 自带旧线；catalog 的 eslint 10 不受影响）、`inquirer@8`、`cli-highlight`、`envinfo`、
  `figures`、`yargs`、`joi`、`vm2`、`detect-port`。
- runner 侧：`webpack-chain`、`webpackbar`、`webpack-format-messages`、`babel-loader`、
  `babel-preset-taro`、`babel-plugin-const-enum`、`babel-plugin-dynamic-import-node`、
  `babel-plugin-polyfill-corejs3`、`babel-plugin-transform-imports-api`、
  `babel-plugin-transform-solid-jsx`、`css-loader`、`style-loader`、`vue-loader`、
  `postcss-loader`、`sass-loader`、`less-loader`、`stylus-loader`、`resolve-url-loader`、
  `mini-css-extract-plugin`、`css-minimizer-webpack-plugin`、`copy-webpack-plugin`、
  `html-webpack-plugin`、`html-minifier`、`esbuild-loader`、`autoprefixer`、`fraction.js`、
  `postcss-modules-values`、`serialize-javascript@7.1.4`、`miniprogram-simulate`、`j-component`、
  `expr-parser`、`miniprogram-exparser`、`miniprogram-compiler`、`miniprogram-api-typings`、
  `jsdom`、`pretty-error`、`renderkid`、`dom-converter`、`utila`。
- 组件 H5 实现：`@stencil/core`、`swiper@11.1.15`、`hammerjs`、`hls.js`、`classnames`、
  `rollup@3.30.0`。

> **反例（别按「包名不在锁里」验收）**：`webpack@5.105.4`、`postcss@8.5.34`、`express@5.3.0`
> 等包名**仍会留在主锁** —— admin / server / tooling 另有可达路径，消失的只是 miniapp 的 peer
> 上下文条目。同理 `launch-editor` / `shell-quote` / `websocket-driver` / `@babel/core` 还有
> 非 Taro 消费者（见 ③）。判据用 `pnpm -C <importer> why <pkg>` 的消费者面，不用名字清单。

#### ② `audit.ignore` 里 Taro 专属待删条目（16 条，2026-12-08 读数）

| GHSA                                                                                                                                             | 现命中的 Taro 副本                                | 删前核对                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- | ------------------------------------------- |
| `GHSA-r5fr-rjxr-66jc`、`GHSA-xxjr-mmjv-4gpg`                                                                                                     | `lodash@4.17.21`（@tarojs/plugin-framework-vue3） | `pnpm why lodash` 只剩 4.18.1（不在 range） |
| `GHSA-9jgg-88mc-972h`、`GHSA-4v9v-hfq4-rm2v`、`GHSA-79cf-xcqc-c78w`、`GHSA-mx8g-39q3-5c79`、`GHSA-f5vj-f2hx-8m93`、`GHSA-m28w-2pqf-7qgj`（6 条） | `webpack-dev-server@4.15.2`                       | `pnpm why webpack-dev-server` 零命中        |
| `GHSA-g84c-rxfj-3j2c`                                                                                                                            | `webpack-dev-middleware@5.3.4`                    | `pnpm why webpack-dev-middleware` 零命中    |
| `GHSA-mp2f-45pm-3cg9`、`GHSA-h39j-r5qq-r9mm`、`GHSA-jwp9-9v96-94mx`、`GHSA-hrh2-vp3x-79xf`（4 条）                                               | `decompress@4.2.1`                                | `pnpm why decompress` 零命中                |
| `GHSA-8jmw-wjr8-2x66`                                                                                                                            | `git-clone@0.1.0`                                 | `pnpm why git-clone` 零命中                 |
| `GHSA-pfrx-2q88-qq97`                                                                                                                            | `got@8.3.2` / `got@9.6.0`                         | 只剩 11.8.6 / 14.6.6（不在 range）          |
| `GHSA-rc47-6667-2j5j`                                                                                                                            | `http-cache-semantics@3.8.1`                      | 只剩 4.2.0（不在 range）                    |

每条删除前都跑一次 `pnpm walnut security:reconcile`（在线）核对已无命中；`audit.ignorePrune`
只管 `pnpm audit --fix` 的僵尸清理，不替代这一次人工核对。

**留着、但要把 reason 里的 Taro 半边收窄的条目**（有非 Taro 副本继续命中）：

- `GHSA-67mh-4wv8-2f99`（esbuild 0.21.5）：Taro 退场后仍由 docs 的 `vite@5.4.21`（以及
  css-minimizer / terser 的 peer 上下文）命中 → 条目保留。
- `GHSA-3g3m-2fjr-6pw4`（**glob，不是 esbuild** —— 按 GitHub advisory API 核对）：
  `@tarojs/plugin-doctor` 与 `stylus@0.64.0` 共用 `glob@10.5.0`，后者留在 mobile-app 构建期 →
  条目保留，reason 只删 Taro 字样。
- `GHSA-g3hv-75wg-m249`、`GHSA-c859-jr93-m5j4`（minimatch）：仍由 `@electron/universal`、
  `@swc/cli`、`@nestjs/cli`、`app-builder-lib`、`editorconfig`、`mjml-cli` 的 9.0.9 / 10.2.6
  副本命中 → 条目保留。
- 其余（vite / docs 8 条、sharp 3 条、undici / mjml 8 条、katex 1 条）与 Taro 无关，不动。

#### ③ catalog / overrides / 安装策略

| 位置                                                                                                                           | 要删 / 保留                                    | 理由（2026-12-08 锁）                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| catalog `@tarojs/*` 10 键                                                                                                      | 删                                             | 唯一消费者是 miniapp                                                                                       |
| catalog `babel-preset-taro`、`css-loader`、`style-loader`、`vue-loader`、`webpack`、`postcss`、`tsconfig-paths-webpack-plugin` | 删                                             | 只有 miniapp 以 `catalog:` 声明；`webpack` / `postcss` 仍被其他 importer 传递解析，删 catalog 键不影响它们 |
| catalog `@babel/core`、`@babel/runtime`                                                                                        | 删                                             | 只有 miniapp 直接声明；`@babel/core` 的 **override 要留**（compodoc 链）                                   |
| catalog `@vue/compiler-sfc`、`@weapp-vite/miniprogram-automator`                                                               | 保留                                           | weapp-vite / Vue SFC 编译面；后者是 D6 就位的 automator 实现                                               |
| override `adm-zip`、`decode-uri-component`、`html-minifier`、`serialize-javascript`、`swiper`                                  | 删                                             | 唯一消费者都在 Taro 链                                                                                     |
| override `postcss`                                                                                                             | 删（重算锁后确认无 7.x 副本残留）              | 原条目只为 miniprogram-simulate 的 7.0.39                                                                  |
| override `@babel/core`                                                                                                         | 保留                                           | compodoc 仍解析 7.28.6                                                                                     |
| override `launch-editor`、`shell-quote`                                                                                        | 保留                                           | node-modules-inspector 仍用                                                                                |
| override `websocket-driver`                                                                                                    | 保留                                           | compodoc 的 live-server 仍用                                                                               |
| override `webpack`                                                                                                             | 先留，重算锁后重评                             | 其他 importer 也解析 5.105.4；确认无 peer 回退再删                                                         |
| `publicHoistPattern` 的 `@tarojs/taro-loader`                                                                                  | 删                                             | Taro loader 解析缺陷随 Taro 消失                                                                           |
| `allowBuilds` 的 `@tarojs/binding`、`@tarojs/cli`                                                                              | 删（连同注释）                                 | 不再安装                                                                                                   |
| `trustPolicyExclude` 的 `detect-port@1.6.1`、`rollup@3.30.0`                                                                   | 删                                             | 唯一消费者都是 Taro                                                                                        |
| `minimumReleaseAgeExclude` 的 Babel 7.29.17 批次                                                                               | 注释写明 Taro 是唯一理由；条目已过龄期，整段删 | override `@babel/core` 的 compodoc 理由仍在，但与本豁免无关                                                |

#### ④ 投影与门禁再生

1. `pnpm install` 重算主锁 → `pnpm walnut dedupe:check`（D3 预算门禁）必须仍绿。
2. `pnpm walnut audit:check` —— 删登记后仍是「当前命中 ⊆ 快照」；`audit-baseline.json` 当前为空
   （D7 清零），若出现真实可达命中按决策树处置，**不许用 ignore 遮盖**。
3. `pnpm walnut security:reconcile --emit-triage-rule` —— 重新生成进仓的
   `tooling/scripts/src/ci/dependabot-triage-rule.txt`（清单从 41 条降到 24 条），提交 diff。
4. `pnpm walnut security:reconcile --emit-osv-config` —— 重生成根 `osv-scanner.toml`
   （去掉 16 条 Taro 与 1 条已无命中的 glob、合计 24 条，收窄相关 reason）。它是投影，别手改。
5. `pnpm walnut security:reconcile`（在线）—— 核对四桶：Taro 包已不在看板时，删掉的 GHSA 不应
   再出现在「可 dismiss」；若 GitHub 侧仍留 open 告警，按告警上的包是否已从 lock 消失决定
   dismiss（理由 `not_used`）或按新增欠账处理。
6. `pnpm walnut osv:scan` + weekly workflow —— 投影与扫描一致；`audit-baseline.json` 只在确有
   真实欠账时用 `pnpm walnut audit:baseline --reason "<指针>"` 更新，当前预期不需要。

#### ⑤ d.ts / 配置 / 测试 / CI 痕迹（grep 位置）

- `apps/miniapp/types/global.d.ts:1` —— `/// <reference types="@tarojs/taro" />`，换成 weapp-vite
  的全局类型或删除。
- `apps/miniapp/config/index.ts`、`config/dev.ts`、`config/prod.ts` —— `UserConfigExport` /
  `defineConfig` 来自 `@tarojs/cli`，还有 webpack5、prebundle、`@tarojs/taro-loader` 解析等注释；
  整目录按 weapp-vite 配置重写。
- `apps/miniapp/babel.config.json` —— `babel-preset-taro`；weapp-vite 不走这条 Babel 预设。
- `apps/miniapp/tsconfig.json`、`tsconfig.node.json` —— Taro CLI cwd / `jsx: preserve` 注释。
- `apps/miniapp/turbo.json:3`、`apps/miniapp/eslint.config.ts:3` —— Taro 编译链注释。
- `apps/miniapp/README.md` —— 构建链、`src/http/taro-client.ts`、issue #4439、prebundle 叙述。
- `knip.config.ts:202-205` 与 `:368-381` —— Taro 约定式入口、loader 解析说明与
  `ignoreDependencies` 的 `@tarojs/*` / `babel-preset-taro`。
- `.gitignore:14` —— Taro SWC 编译缓存规则（apps/miniapp/.swc/，构建期生成，删规则即可）。
- `.github/workflows/osv-scanner.yml:16` —— 「D8 拆出 Taro 独立锁根」的注释；迁移后改为单锁根。
- `pnpm-workspace.yaml` —— ③ 表格里的条目与约二十处 Taro 注释（`publicHoistPattern` /
  `allowBuilds` / catalog / overrides / `trustPolicyExclude` / `audit` 分组）。
- `apps/miniapp/test/weapp.e2e.spec.ts` 已是 `@weapp-vite/miniprogram-automator`（D6 就位），
  迁移后只需回归，不删。

#### ⑥ 保留项（不要一起删）

- `@weapp-vite/miniprogram-automator@1.5.8` 及其传递链 `@weapp-vite/qr`、`sharp@0.35.6`、
  `@img/sharp-*` 平台包、`tslib` —— 这是 D6 的 automator 实现，**不是 Taro**；它们确实只从
  miniapp 可达，但迁移后仍要保留。
- `@vue/compiler-sfc`、`vue`、`typescript`、`eslint`（catalog 10.x）、`vitest`、`vue-tsc` ——
  miniapp 继续需要。
- 还有非 Taro 消费者的包与 override：`webpack`、`postcss`、`express@5.3.0`、`launch-editor`、
  `shell-quote`、`websocket-driver`、`@babel/core`（见 ③）。
- `osv-scanner.toml` / `audit-baseline.json` / `dependabot-triage-rule.txt` 都是投影或快照，
  按 ④ 再生，不手改。

## 5. 风险与边界

- **规则不可导出**：auto-triage 规则没有 API / IaC，真源必须留在 `auditConfig`；D2 的漂移检测是
  唯一防止「规则与登记簿分叉」的机制，不能省。
- **Renovate 会动 overrides**：`pnpm-workspace.overrides` 是合法 depType，冻结规则写错一个键就
  可能让安全钉被升级跨线——D4 的验收以 dry-run 输出为准，不以配置文件看起来对为准。
- **patch 不消账**：D7 评估后选了「移除」而非 `pnpm patch`；若将来对某个真实欠账选 patch，
  告警仍须留在 audit 输出与快照里 —— 这是刻意保留的可见性，不许为了「看板干净」把它转成 ignore。
- **Taro 退场不是隐身衣**：D8 的「独立锁」方案已作废，但风险仍在 —— Taro 树从主锁消失不等于
  这些包不存在过；迁移 PR 必须按 §4.3 把登记、catalog / overrides、投影一起清干净，别留下
  「登记还在、包已不在」的僵尸条目，也别让 weapp-vite 的新链绕过 audit / OSV 覆盖。
- **计数会腐烂**：本篇只保留 2026-12-08 的背景读数；实施后以门禁输出与看板为准，不在常驻文件里
  抄读数。

## 6. 流程层补齐（E 系列，2026-12-14）

来源：横向对比 GPT 方案后吸收的 5 个流程层点；技术架构（三档处置、快照棘轮、OSV 投影、Renovate）不变。

| 编号 | 补齐项                                                                   | 状态                                                             |
| ---- | ------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| E1   | 告警 SLA 与判定因子（可达性 / EPSS / KEV / 修复版本 / scope / 暴露面）   | 已实施（治理页 §2.1–§2.2）                                       |
| E2   | reconcile 输出 EPSS 信号                                                 | 已实施（`security-reconcile.ts`）                                |
| E3   | GitHub reachability analysis 可用性记录                                  | 不可用记录（需 GHEC；个人账号 Free 下 API `verdict = disabled`） |
| E4   | `audit.ignore` 登记 owner / review-by 元数据 + reconcile 缺失 / 到期告警 | 已实施                                                           |
| E5   | 分支保护 required status checks（CI 5 个 job + Dependency review）       | 已实施（`main` 分支保护配置）                                    |

## 7. 例外登记现代化与 Renovate 护栏（2026-12-14）

**动机**：`pnpm-workspace.yaml` 里的 `audit.ignore`（旧称 `auditConfig`）已积累成大段 GHSA 哈希 +
分组注释，结构化字段（owner / review-by / 判据 / 链路理由）只能从注释里正则提取；文档里多处
「三本账」也把旧键名当现行设计。维护者要求把它改成一处结构化单一真源，并顺手清掉本轮可修的条目。

**新单一真源**：根目录 `dependency-exceptions.yaml`（`version: 1` + `groups`：每组带 `id` / `title` /
`criteria`（`docs-only` / `build-only` / `not-loaded`）/ `packages` / `owner` / `review-by` /
`reason` / `advisories`）。解析模块 `tooling/scripts/src/ci/dependency-exceptions.ts` 严格校验
（版本、分组 id 唯一、判据合法且非空、owner 以 `@` 开头、真实 `YYYY-MM-DD`、GHSA 正则与全文件唯一、
reason 非空、packages 非空字符串数组），并提供 `readDependencyExceptions` / `extractExceptionGhsas` /
`reviewDueReport`（已到期 / 30 天内到期）。`pnpm-workspace.yaml` 的整个 `audit:` 块（`ignore` +
`ignorePrune`）删除，原位只留指针注释。

**投影与门禁改造**：

- `security-reconcile.ts`：删掉旧注释解析（`extractIgnoreEntries` 等）与 `yaml` 依赖；OSV 投影的
  例外条目 `effectiveUntil` 取所属分组 `review-by`（已知残余仍取生成日 + 90 天）；auto-triage 规则名
  改为 `dependency exceptions accepted (see dependency-exceptions.yaml)`；元数据校验改用
  `reviewDueReport`（输出「例外登记元数据（owner / review-by）：已到期 X 条；30 天内到期 Y 条」）。
  重新生成并提交 `osv-scanner.toml` 与 `dependabot-triage-rule.txt`。
- `audit-gate.ts`：新增纯函数 `filterExceptedHits`，`audit:check` / `audit:baseline` 现在运行
  `pnpm audit` 全量（不再依赖 pnpm ignore），扣除例外登记覆盖的 GHSA 后再与快照比较（只减不增语义不变）。
- 同步更新 `osv-scan.ts`、`commands.ts`、`prepush.ts`、`dependency-review.yml`（保留
  `GHSA-587h-7wmj-h5pm` 豁免，指针改指 `dependency-exceptions.yaml` 的 `docs-vitepress-vite` 分组）、
  `comment-rules.ts` 与文档页 `monorepo/dependency-security.md`。

**可修条目清理**：catalog 的 `sharp` 从 0.35.5 统一到 0.35.6（`pnpm why sharp -r` 收敛为单副本，
admin 构建的 image optimizer 链通过），原 3 条 sharp GHSA 不再需要例外；新增 scoped override
`undici@6.28.0: 6.29.2`（只抬 6.x 副本，7.30.3 / 8.14.0 保留），8 条 undici GHSA 从 `pnpm audit`
消失，server 构建通过。例外登记从 24 条降到 13 条（docs vite 8 / katex 1 / esbuild 1 / glob 1 /
minimatch 2）。

**Renovate 4 条护栏**（`.github/renovate.json`，保留 overrides 冻结规则）：① 冻结 `typescript` 与
`typescript-native-bridge`（catalog 是 `npm:typescript-native-bridge@…`，必须人工升级验证）；② 关闭
gradle manager（Android native gradle 文件不归 Renovate 管，顺带消掉 Maven Central rate-limit 噪音与
java-jdk v25 提案）；③ 关闭 dockerfile `node` 更新（保持 Node 24 基线）与 postgres major（DB 大版本走
独立迁移）；④ GitHub Actions major 单独分组 `GitHub Actions (major)` / `github-actions-major`
（非 major 仍走 `group:allNonMajor`）。配置经 `renovate-config-validator` 校验通过。

**2026-12-15 复核**：

- `prom-client` 被 npm 标记 deprecated（官方迁移 `@prometheus-io/client`）→ 已迁移至 `@prometheus-io/client`；Renovate Deprecations/Replacements 应清零。
- `vitepress` 复核：npm latest 仍 `1.6.4`、next `2.0.0-alpha.21`（GitHub release 最新同），尚无 2.0 stable → 未升级；vite 5 例外继续保留，待 stable 发布再做 docs 升级批次。

> 旧称说明：历史章节里的 `auditConfig` / `audit.ignore` / `audit.ignorePrune` 均指旧登记机制，
> 现行设计以 `dependency-exceptions.yaml` 为准。
