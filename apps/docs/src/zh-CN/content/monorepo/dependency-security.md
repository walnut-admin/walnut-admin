---
docType: reference
owner: monorepo
stability: iterating
stabilityReason: 依赖安全治理随门禁调整，页内含轮次与日期注记，待收口后转稳定
---

# 依赖安全治理：三档处置、门禁与对账

> **这一页回答什么**：拿到一条漏洞告警该走哪条路、门禁什么时候会红、红了怎么办、
> GitHub 侧的告警看板怎么和 pnpm 侧的例外登记对账。
>
> **口径**：本页不抄读数（告警数 / 包数 / 版本号都会腐烂）。现状以命令输出与
> `dependency-exceptions.yaml` 为准；新增或修改处置规则时先改判据，再改这里的文字。
>
> 2026-12-14 例外登记迁出 pnpm-workspace.yaml。

## 0. 三本账，各管一段

| 账本        | 位置                                                                                                                                        | 记什么                                                 | 谁在看                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------- |
| 例外登记    | 根目录 `dependency-exceptions.yaml`（结构化单一真源：`groups` → `criteria` / `packages` / `owner` / `review-by` / `reason` / `advisories`） | 已判**不可达**的 GHSA 及判据                           | `audit:check` 扣除覆盖集合；`security:reconcile` 投影 OSV / auto-triage |
| audit 快照  | `audit-baseline.json`（已生成，内容随清账进度维护，由 `pnpm walnut audit:baseline` 更新，与 `tooling/scripts/src/ci/` 同目录）              | **真实可达但暂未修**的存量，每条带 reason 指针         | `pnpm walnut audit:check` 只允许「待处理命中 ⊆ 快照」                   |
| GitHub 看板 | Dependabot alerts                                                                                                                           | 上游 advisory 的全部 open 告警，不认 pnpm 侧的例外登记 | 人 + `pnpm walnut security:reconcile` 对账                              |

`pnpm-workspace.yaml` 不再有审计 ignore / prune 块：`pnpm audit` 现在全量输出，例外登记
由根 `dependency-exceptions.yaml` 单一承载（解析器 `tooling/scripts/src/ci/dependency-exceptions.ts`
做严格校验：version / 分组 id 唯一 / criteria 取值 / owner / review-by / GHSA 正则与全局唯一）。
**投影不是真源**：`osv-scanner.toml` 与 `dependabot-triage-rule.txt` 都由
`pnpm walnut security:reconcile --emit-osv-config` / `--emit-triage-rule` 从它机械生成。

三层**互补、不互相替代**：例外登记在 `audit:check` 里被扣除（让不可达项不进入快照比较）；
快照兜住真实可达的存量；Dependabot 看板是上游视角的全集。只改其中一层，另两层就会漂。

## 1. 三档处置判据

### 档一 · 升级（第一选择）

semver 兼容范围内有补丁 → 改 **catalog** 或直接依赖声明。本仓「升级依赖」通常就是改
`pnpm-workspace.yaml` 的 `catalog:` 一行（见 [pnpm Catalog](./pnpm-catalog.md)）。

判据：消费者声明的范围**允许**补丁版本，且升级后锁文件真的解析到新版本。改了声明没跑
`pnpm install` 会在 CI 的 `--frozen-lockfile` 与 `lint:lockfile` 段当场红。

### 档二 · override 钉版

适用：消费者声明的范围允许补丁版，但锁文件冻结在旧解析；或需要跨 consumer 统一同一份副本。
在 `pnpm-workspace.yaml` 的 `overrides:` 段钉版。**每条必须四件套**（缺一件就不许合）：

```yaml
overrides:
  # ① 链路上下文：谁拉的、哪条边、运行时还是构建期
  # ② GHSA 引用：命中的 advisory 与 patched 范围
  # ③ 钉版理由：为什么是这个版本、为什么不跨 major
  # ④ 验收标准：跑什么能证明没坏
  some-package: 1.2.3
```

- **跨 major 的钉版必须真实构建验证**（simple-git 4.x 先例）：编译通过不等于调用面没变，
  要列出实际跑过的构建 / 测试 / 页面回归。
- **只钉命中的消费者副本**时用 selective override（`'glob@13.0.6': '14.0.7'` 形态），
  不要用一个全局键把别的 major 线一起改掉。
- 钉版是**临时脚手架**：上游升级后要复核消费者声明范围，能解除就解除（`tar` 这类
  electron-builder 链上的 override 尤其如此）。

### 档三 · 例外登记

只有满足下列判据之一才允许进根 `dependency-exceptions.yaml` 的例外登记，**每个分组用
`criteria` 字段写明是哪一档**（允许值 `docs-only` / `build-only` / `not-loaded`，可多选）：

1. ① **仅 docs 站**：只在文档站构建 / 预览时可达，不随 admin / server 产物出包；
2. ② **仅构建期工具链**：只在构建期执行，不进 dist、不进运行时；
3. ③ **装了不加载**：服务端装了但运行期不加载（可选 peer 的未使用 adapter、bin-only 依赖等）。

**真实可达且处置不了的项不许登记**。这类走 `pnpm-workspace.yaml` 文件尾的**残余注释**显式
留痕（不进例外登记），让它们继续出现在 `pnpm audit` 输出与快照里，直到有补丁或换掉消费链。
例外登记分组的 `reason` 写清链路 / 判据 / 复评触发；`review-by` 与季度复核节拍对齐
（**复核先删已无命中的登记条目，再重跑生成器**）。

反例：嫌告警吵就 ignore、把整条工具链加进 ignore 只留结论、reason 写「accepted」而不写指针
—— 这三种都会让下一轮的人无法判断它为什么可以留下。

## 2. 处置决策树

1. **定位链路**：`pnpm -C <importer> why <pkg>`，或直接读 `pnpm-lock.yaml` 的
   `importers:` / `packages:` 段。同包多 major 共存是常态，必须逐副本对 `vulnerable_range` 判命中。
2. **判可达性**：运行期可达 / 仅构建期 / 仅 docs / 装了不加载。判据要能说出来源
   （哪条边、哪个 adapter、哪个 bin）。
3. **可达** → 档一升级；范围允许但锁文件不跟 → 档二 override；无补丁 → 在
   「换包 / 升父包 / 等上游」三选一，并把选择写进残余注释或处置记录。
4. **不可达** → 档三登记，写明判据 ①②③ 中的哪一个。
5. **落门禁**：任何「新增」都必须能被 G1 或 G2 拦住（见下节）；修完 / 登记完再更新快照。

### 2.1 告警 SLA 与优先级

内部默认目标（单维护者场景按「下一次可安排修复」理解，不是对外承诺）：

| 优先级 | 判定（先过第 2 节决策树）                                        | 目标时效           |
| ------ | ---------------------------------------------------------------- | ------------------ |
| **P0** | critical 且运行期可达；或 CVE 在 CISA KEV 且可达                 | 立即（当天）       |
| **P1** | high 且运行期可达；或 critical 仅构建 / 开发期但处于 CI / 发布链 | 24–72 小时         |
| **P2** | moderate 运行期可达；或 high 仅构建 / dev 且不触达产物           | 7–14 天            |
| **P3** | low、仅 docs 站、或已登记接受项                                  | 维护窗口或季度复核 |

范围说明：

- **已登记接受项与快照残余不走 SLA 计时**：前者按 `dependency-exceptions.yaml` 分组的
  `review-by`、后者按 `osv-scanner.toml` 的 `effectiveUntil` 与季度复核节律处理。
- **新告警先走决策树再套 SLA**：先判可达性与三档处置，SLA 是处置排序目标，不是绕过判据的捷径。

### 2.2 判定因子

| 因子           | 怎么用                                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **可达性**     | 运行期 > 构建期 > dev > docs / 不加载；手工沿锁文件链路判定（`pnpm -C <importer> why <pkg>`）                                        |
| **EPSS**       | GitHub alert 自带（`security_advisory.epss.percentage`），`security:reconcile` 每行输出展示；只作排序 / 优先级信号，**不作豁免依据** |
| **KEV**        | CISA 已知被利用漏洞目录，人工核对 CVE；在列且可达时至少 P1                                                                           |
| **修复版本**   | `first_patched_version` 为空走换包 / 升父包 / 残余三选一（见决策树第 3 步）                                                          |
| **依赖 scope** | 区分 runtime / dev，用 `pnpm audit --prod` 对照                                                                                      |
| **暴露面**     | admin / server 对外运行时 > desktop 安装包 > docs 站 > 构建机                                                                        |

### 2.3 GitHub reachability analysis 不可用记录

GitHub 原生 **reachability analysis** 于 2026-10 公测，但需要 GitHub Enterprise Cloud：
本仓个人账号 Free 不可用，2026-12-14 实测 alert 的 `reachability.verdict = disabled`。
因此当前可达性仍靠人工判定（见 2.2）；未来仓库转入 Enterprise Cloud 后可启用该能力，
但它只作排序信号，**不会自动关闭告警，也不能自动删除 `dependency-exceptions.yaml` 例外登记**。

## 3. 门禁清单

| 闸                                      | 触发面                                                                                                                                                                                                                                  | 何时红                                                                                                                                                     | 红了怎么办                                                                                                                                      |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **G1** `pnpm walnut audit:check`        | 本地 `prepush`（`tooling/scripts/src/ci/prepush.ts` 的 `audit` 段）、CI 的 quality job、发版电池                                                                                                                                        | `pnpm audit` 全量命中扣除 `dependency-exceptions.yaml` 例外登记覆盖后，待处理项出现快照外的 **(GHSA, 包)**；快照文件缺失时是「前置条件未满足」（退出码 2） | 先按决策树处置新增项；确认要存留就 `pnpm walnut audit:baseline --reason "<指针>"` 更新快照并 review。快照缺失就先跑 `audit:baseline` 生成初值   |
| **G2** `dependency-review`              | PR（`.github/workflows/dependency-review.yml`）                                                                                                                                                                                         | 本 PR 新增依赖里有 critical / high（`fail-on-severity: high`）                                                                                             | 升级 / 钉版 / 换包；它只看增量，不接受「存量也有」作为理由                                                                                      |
| **G3** `pnpm walnut security:reconcile` | 人工季度对账 + 大升级批次后                                                                                                                                                                                                             | 不红：只读输出三张清单                                                                                                                                     | 按第 4 节 dismiss / 处置；新增欠账回到决策树                                                                                                    |
| **G4** 依赖自动 PR（Renovate）          | **已引入，保守模式**（`.github/renovate.json`）：周批 `lockFileMaintenance` + 安全 PR 插队；`pnpm-workspace.overrides` 冻结、typescript（TNB）冻结、gradle 关闭、docker node 与 postgres major 关闭、actions major 分组、不开 automerge | —                                                                                                                                                          | 版本升级仍以 catalog + 人工批次为主；PR 走仓库 CI + prepush 闸，跑稳后再议 `automergePatch`                                                     |
| **G5** `pnpm walnut osv:scan`           | CI weekly（`.github/workflows/osv-scanner.yml`，官方 action 钉 `v2.8.0`）+ 本地手动                                                                                                                                                     | 根锁命中 `osv-scanner.toml` 投影之外的漏洞；投影条目过了 `effectiveUntil` 也会复红                                                                         | 先按决策树处置；确认不可达才登记 `dependency-exceptions.yaml` 并重跑 `security:reconcile --emit-osv-config`；真实可达走残余 + 快照（见第 7 节） |
| **BP** 分支保护 required checks         | GitHub `main` 分支保护（2026-12-14 通过 API 设置）                                                                                                                                                                                      | 必需检查未通过 / 未在该 PR 报告；`strict: false` 不要求分支保持最新                                                                                        | 等检查通过；改 CI job 名时同步改分支保护配置                                                                                                    |

**分支保护 required status checks**：`main` 已设为必需的检查包括 CI 的 5 个 job ——
`Lint / Types / Test / Boundaries`、`Build (server + shared packages, admin if secrets available)`、
`OpenAPI drift (export + generate)`、`Auth authorization matrix (DB-backed)`、
`Real server process e2e (dist + HTTP)`，以及 `Dependency review (fail on high)`。
`strict: false` 表示不要求分支保持最新；改 job 名必须同步改分支保护配置，否则必需检查对不上会卡住 PR。

补充：**G1 的「只减不增」是刻意的**。清账完成前 audit 全量是红的，按阈值设闸会立刻被整段
豁免；快照让存量可见、新增必红。清掉一条就从快照删一条 —— `audit:check` 会把「快照里已无命中」
的条目提示出来，删除动作本身就是清账进度。

**术语澄清（Renovate 的安装面）**：Renovate 不是手机 App，是 **GitHub App** —— GitHub 平台上的
机器人集成。安装 = 网页 repo Settings → GitHub Apps → Renovate → Install / Configure 授权本仓库；
装完它在 PR 里以 `renovate[bot]` 出现，配置真源仍是 `.github/renovate.json`，没有命令行安装步骤，
也不需要本地常驻进程。

**Renovate 托管面（Mend Developer Portal）**：2026-12-14 已通过 Mend Developer Portal 配置托管版
Renovate（免费 Community 计划）。Mend 免费版仅提供 Renovate（升级自动化）；其 SCA/SAST/IaC 引擎
为付费不可用 → 不替代 OSV-Scanner，两者互补：Renovate 负责升级 / PR，OSV 负责独立漏洞扫描与到期复红。

## 4. GitHub 侧对账 SOP

### 4.1 拉取 open alerts

- 端点：`GET /repos/{owner}/{repo}/dependabot/alerts?state=open&per_page=100`；
- **不支持 `page` 参数**（会 400），必须读响应 `Link` 头的 `rel="next"` 游标翻页；
- 认证：本地 `git credential fill` 里的 PAT（alerts 端点要求 `security_events` 或 repo admin）。
  仓库里已把方法固化成 `pnpm walnut security:reconcile`（`tooling/scripts/src/ci/security-reconcile.ts`），
  它只读、不执行任何写操作。

### 4.2 三张清单怎么用

- **可 dismiss**：GHSA 命中 `dependency-exceptions.yaml` 例外登记 —— 已按判据 ①②③ 接受，GitHub 侧可以关；
- **应关注**：命中 audit 快照 —— 真实可达但暂未修，保持 open，按快照里的 reason 推进；
- **新增欠账**：两边都不在 —— 回到决策树，处置完再更新登记或快照。

注意：Dependabot 按「告警」计、pnpm 按「advisory × 解析副本」计，两边总数对不上是正常的。
**对账一律以 (包, GHSA) 集合为准，不比总数。**

### 4.3 dismiss 的动作与理由

- `PATCH /repos/{owner}/{repo}/dependabot/alerts/{number}`，`state: "dismissed"`；
- 理由映射：
  - 判据 ③（装了不加载）→ `not_used`；
  - 判据 ①②（仅 docs 站 / 仅构建期）→ `tolerable_risk`；
- `dismissed_comment` **必须写指针**：指向 `dependency-exceptions.yaml` 的分组 / 条目、
  残余注释或处置记录，不许只写「accepted」/「已接受」。
- 权限：dismiss 需要 `security_events` 级权限。本地 PAT 的 GET 已验证可用；**批量 dismiss 前
  先用一条验证 PATCH 权限**，不行就换 `gh auth login` 后用 `gh api`。
- dismiss 不等于修复：告警随时可 reopen，理由留痕在告警上；季度对账保证不漂移。

### 4.4 EPSS 与登记元数据

- `pnpm walnut security:reconcile` 的每个桶行末尾展示 EPSS 百分比（`EPSS 12.34%`；字段缺失时为
  `EPSS —`）。EPSS 只用于排序 / 优先级判断，不能作为例外登记的豁免依据。
- `dependency-exceptions.yaml` 的每个分组带 `owner`（`@handle`）与 `review-by`（真实
  `YYYY-MM-DD`）；解析器严格校验（缺字段 / 非法日期 / 非法 GHSA 直接抛）。已到期由 reconcile 以
  warning 告警，30 天内到期用信息行提示。
- 例外条目在 `osv-scanner.toml` 投影中的 `effectiveUntil` 取所属分组的 `review-by`（季度
  复核节拍）；复核时确认条目仍成立后再续期。

## 5. 本仓案例索引

### 5.1 overrides 先例（四件套范式）

`pnpm-workspace.yaml` 的 `overrides:` 段每条都是先例，代表条目：

| 条目                                                                          | 它示范了什么                                                                                                |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `body-parser` / `path-to-regexp`                                              | 升父包（platform-express → express）后锁文件复用旧解析，「升外壳没升到洞」——override 才让真正可达的副本换版 |
| `devalue`                                                                     | 锁文件冻结在旧版、消费者范围允许补丁；钉 5.x 而不跨 6.x，因为 svelte 声明的是 5.x API 面                    |
| `fast-uri`                                                                    | 钉精确版本而不是 `>=` 范围：registry 已有 4.x，范围会跨 major 解析                                          |
| `simple-git`                                                                  | 跨 major 钉版 + **真实构建验证**（unplugin-info 的 branch / log / rev-parse 调用面）                        |
| `uuid`                                                                        | 不追最新：选「修掉通告且 CJS 可加载」的最低版本（bull 是 `require('uuid')`）                                |
| `sanitize-html`                                                               | 消费者钉 `~2.13.0`，但运行期 XSS 面必须 override 到 2.x 最新补丁                                            |
| `vitepress>vite`                                                              | 稳定版 VitePress 只声明 vite `^5.4.14`（5.x 线无 patched）；override 到最低 patched 6.4.6 + 真实 docs build |
| `mongoose` / `moment` / `ip-address` / `nodemailer` / `preview-email` / `zod` | 可选 peer、日志轮转、SDK 传递链的「统一副本 + 清通告」低风险收敛                                            |

### 5.2 残余（不进例外登记）

只出现在 `pnpm-workspace.yaml` 文件尾的残余注释里，不登记进 `dependency-exceptions.yaml`。**当前无残余条目**：

- **glob / minimatch**：mailer 的 HandlebarsAdapter 运行期 `require('glob')`，真实可达。
  已随**批 1 的 selective override** 闭环（只钉 mailer 精确声明的 `glob@13.0.6` → 14.0.7，
  不碰 10.x / 13.x 的其他声明）。
- **hbs**：旧口径误以为它服务邮件；实查邮件走 HandlebarsAdapter（直用 `handlebars`），hbs 只被
  OAuth 结果页的 `@Render` 使用且模板为纯静态。D7 已改为静态 HTML 常量并整体移除视图引擎与依赖，
  快照同步清空。

### 5.3 本轮判例

1. **body-parser 坑**：父包升级成功不等于洞被修掉；要看锁文件里真正被解析的副本。
2. **simple-git 跨 major**：override 跨 major 时，「编得过」不算验收，要跑构建期实际调用面。
3. **uuid 的最低可行版本**：最新版不是默认答案，CJS / ESM 形态先于版本号做判据。
4. **fast-uri 的精确钉版**：范围写法会把未来的 major 拉进来，安全补丁一律钉精确版本。
5. **sanitize-html 的运行期面**：`~` 声明挡不住 override，运行期 XSS 优先于「尊重声明范围」。
6. **glob 的 selective override**：只改 mailer 那一条声明命中的副本，避免误伤其他 major 线。
7. **无补丁家族**（decompress / adm-zip / html-minifier / git-clone 等）：换包、升父包、
   等上游三选一，处置不了就按判据 ② / ③ 登记，不许含糊 ignore。
8. **计数口径差异**：Dependabot 与 `pnpm audit` 的总数天然对不上，对账只比 (包, GHSA) 集合。

### 5.4 缓存依赖复核：`cache-manager` / `@keyv/redis`（2026-12-19 Round3）

> 结论：**截至 2026-12-19 10:30 +08 仍不能按官方组合升级；当前保持 `cache-manager 7.2.9` / `@keyv/redis 5.1.6` / keyv 5.6.0 /
> `@nestjs/cache-manager 12.0.5`**。不是「@keyv/redis 不能升」，而是 `cache-manager` 的原生 keyv 6 迁移（v8）还没来，而
> `cache-manager` 最新的 7.2.12 修复版又还差约 22 小时才过本仓 24h 龄期。逐项查询 / 实验 / 补丁见 gitignored
> `verification-artifacts/2026-12-19-round3/reports/cache-keyv-recheck.md`。

- **`cache-manager`**：最新稳定 `7.2.12`（npm 发布 `2026-12-19T00:39:48Z` = **12-19 08:39:48 +08**），**无 8.x / alpha / beta**；
  `7.2.10` 已被 yank。7.2.12 的依赖仍是 **`keyv ^5.6.0`**（`CreateCacheOptions.stores: Keyv[]` 还是 keyv 5 类型），
  其 `main` 分支同样还是 7.2.12 + keyv ^5.6.0；原生 keyv 6 要等 **cache-manager 8**（未发布、无 PR、无 ETA）。
- **`@keyv/redis` / `keyv`**：最新均为 `6.2.0`（2026-12-07 发布，**已过 24h 龄期**）；`@keyv/redis` peer 要求 `keyv ^6.2.0`、
  deps 要求 `@redis/client ^6.4.0`。但已发布的 cache-manager 7.x 仍是 keyv 5 契约 → 官方组合不能原生 keyv 6。
- **24h 满龄**：`minimumReleaseAge: 1440`。`@cacheable/utils@2.5.2` → **12-20 05:21:23 +08**、`cache-manager@7.2.11` → **12-20 05:20:44 +08**、
  `cache-manager@7.2.12` → **12-20 08:39:48 +08** 满 24h；10:30 时 `--frozen-lockfile` 实跑被 `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` 拒。
- **12-20 08:40 +08 起可走**（实际建议 08:45 后，并确认 7.2.12 未被 yank）：
  - **路径 A（最小、保守）**：只升 `cache-manager 7.2.9 → 7.2.12`（保留 keyv 5 / `@keyv/redis 5.1.6`）；已验证 types / build / 全量 server 单测 / 真实 Redis 探针全绿。
  - **路径 B（keyv6 过渡组合）**：`cache-manager 7.2.12` + `@keyv/redis 6.2.0` + `keyv 6.2.0` + 适配 `CacheConfigService`（补丁已含重新生成的 auth 准入清单）；已实测 set/get/mget/mset/del/ttl/wrap、Nest CacheModule、类型、build、全量 server 单测、真实 Redis 探针通过。代价：cache-manager 仍带嵌套 keyv 5.6.0（双副本）、直接 API 仍 keyv5 类型，属上游明确说的 7.x 过渡兼容。
  - **路径 C（官方原生 keyv 6）**：等 `cache-manager 8` 发布（同样要满 24h），再一并升 `cache-manager 8 + @keyv/redis 6.2.0 + keyv 6.2.0 + @nestjs/cache-manager` 适配器（若新版有发版），重跑探针。
- **`@nestjs/cache-manager` 不是 blocker**：最新 `12.0.5`（2026-11-13，已满龄）；本仓传 `createKeyv()` 返回的 Keyv 实例，不受 `#1261` 二次包裹 bug 影响。
- 升级后按 `cache-keyv-recheck.md` §7 的操作清单重放（含重新生成 auth manifest / 全量单测 / 真实 Redis 探针），不要把本轮 worktree 的补丁在未重放的情况下直接套到已前进的 `main`。

### 5.5 白名单升级已落地：`cache-manager 7.2.12` / `@keyv/redis 6.2.0`（2026-12-19 Round4）

> 结论：**已按 24h 满龄 + 精确版本最小豁免落地**（`95803a06`，本地未 push）：`cache-manager` 7.2.9 → **7.2.12**、`@keyv/redis` 5.1.6 → **6.2.0**；`keyv` 不在 catalog（由 `@keyv/redis@6.2.0` 的 peer 解析到 `keyv@6.2.0`）；`@nestjs/cache-manager` 保持 12.0.5。`CacheConfigService` 按 7.2.12 适配显式 `RedisClientOptions` / `password` 泛型 / `createKeyv(connection)` / `keyvInst.ttl`，并重新生成 auth 准入清单。**未关闭 24h 策略、未用名称通配**。

- **白名单（精确版本，临时）**：`pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude` 只有两项：`cache-manager@7.2.12` 与 `@cacheable/utils@2.5.2`（`@cacheable/utils` 为 `cache-manager@7.2.12` 的传递依赖）。两条都于 **2026-12-20** 满 24h（05:21 / 08:39 +08）；注释 `review-by: 2026-12-20`。
- **到期移除（必须）**：**2026-12-20 08:45 +08 之后**，确认两包仍存在、未被 yank 且已满龄后，删除 `minimumReleaseAgeExclude` 整块并重跑 `pnpm install` 更新 lock；**不得让豁免长期驻留**（该豁免只覆盖这两个精确版本，不含未来新版本）。若 7.2.12 在满龄前被 yank，按报告回滚。
- **仍是过渡态**：`cache-manager@7.2.12` 仍声明 `keyv ^5.6.0` → 安装树同时有嵌套 `keyv@5.6.0`（`cache-manager` / `@cacheable/utils`）与 peer `keyv@6.2.0`（`@keyv/redis` / `@nestjs/cache-manager`）；原生 keyv 6 的 cache-manager 8 仍无发布。7.2.12 的 `getRaw()` step 0 兼容让本仓 Nest 路径工作。**等 cache-manager 8 发布（并满龄）后再评估**，不因双副本长期改 catalog 结构。
- **验证读数（2026-12-19，按日口径）**：`pnpm install --no-frozen-lockfile` / `--frozen-lockfile --offline --ignore-scripts` 通过；真实 Redis 隔离探针 20/20（`set/get/mget/mset/del/ttl/wrap`、Nest CacheModule、wrap 3 次 loader 只 1 次、TTL 绝对时间、`APP_CACHE_TTL=0` 不过期、`=1500` 生效；未 FLUSH）；server 全量单测 / build / types 通过；`audit:check`（当前 4 条均在例外登记内、待处理 0、快照 0）、`lint:lockfile`、`syncpack:lint`、`dedupe:check`、改动文件 ESLint / oxfmt 全过。逐项见 gitignored `verification-artifacts/2026-12-19-round3/reports/cache-keyv-upgrade.md`。
- **回滚**：catalog 改回 7.2.9 / 5.1.6 + 删除白名单整块 + 还原 `CacheConfigService` 与 auth 清单 + 重跑 `pnpm install`；不要只回 catalog 而留新 lock。

## 6. 运维口径（防退化）

- `minimumReleaseAge`（24h 冷却）的 `minimumReleaseAgeExclude` **加条目必须带理由**；
  现有 Babel 批次条目是范式，补丁自然成熟后整段删除。
- `allowBuilds` 默认拒绝，白名单每条带理由；不要为了装某个包放开全局构建脚本。
- 例外登记的复核：`dependency-exceptions.yaml` 每个分组带 `owner` 与 `review-by`，
  与 `osv-scanner.toml` 的 `effectiveUntil` 同节拍；`security:reconcile` 对已到期告警、
  30 天内到期提示。**先删已无命中的条目，再重跑投影**；新增登记必须落在判据 ①②③ 内，
  真实可达走残余注释。续期前先按判据复核条目仍成立，不许只为消警而改日期。
- audit 快照的复核：与例外登记同期做；`audit:check` 提示「快照里已无命中」时，
  删除对应条目并提交（那就是清账动作）。`audit:check` 运行 `pnpm audit` 全量后先扣除
  例外登记覆盖的 GHSA，只与快照比较待处理集合（只减不增语义不变）。
  **2026-12-19 现状（round3 已清）**：`pnpm walnut audit:check` 在 `03e70d35` 基线为 exit 1
  （命中 14 条：例外 13、待处理 1 = `GHSA-p4f5-76q4-ffq7 / vite [critical]`；`apps/docs` 的
  VitePress 1.6.4 声明 `vite: ^5.4.14`，锁内落到 5.4.21）。round3 按「升级 → override → 例外」第二档处置：
  VitePress 稳定线最新仍是 1.6.4、2.x 只有 alpha，没有兼容 patched vite 的稳定版；故以
  `vitepress>vite: 6.4.6` override 把 docs 的 vite 抬到同时覆盖 9 条 vite 通告的最低 patched 版本
  （5.x 无补丁、6.4.6 仍在维护），其 peer 范围用 `peerDependencyRules` 显式放行。同批删除已不再命中的
  `docs-vitepress-vite`（8 条）与 `build-esbuild`（1 条）例外、`vite@5.4.21` 的 `trustPolicyExclude`，
  并重生成投影。修后 `audit:check` exit 0：命中 4 条（例外覆盖 4、待处理 0、快照 0），13 条例外 → 4 条；
  docs build 330 页 / pagefind / mermaid 渲染、docs types:check / lint 与 `@walnut/scripts` 全量单测均通过。
  证据见 `verification-artifacts/2026-12-19-round3/reports/audit-vite.md`。
- 投影的复核：改 `dependency-exceptions.yaml` 或快照后重跑 `pnpm walnut security:reconcile
  --emit-osv-config` 与 `--emit-triage-rule`（`osv-config.test.ts` / `triage-rule.test.ts`
  会拦「真源改了、投影没重生成」）；`effectiveUntil` 到期复红是设计信号，续期前先按判据复核条目仍成立。
- 新告警的入口：第 2 节决策树 → 第 3 节门禁 → 第 4 节 GitHub 对账。

## 7. 第二审计源：osv-scanner（D5）

`pnpm audit` 查 npm registry 的 bulk advisories（只有 GHSA），`osv-scanner` 查 OSV.dev
（带 CVE / GHSA 别名与跨生态数据）。两者是**独立数据源**，不是替代关系：

- **不替代 `audit:check` 棘轮**：OSV 没有「只减不增」的快照语义。存量 / 新增的判定仍由
  audit 快照 + `audit:check` 守；OSV 只负责跨源复核与到期复红。
- **投影不是真源**：根 `osv-scanner.toml` 由 `pnpm walnut security:reconcile
  --emit-osv-config` 从 `dependency-exceptions.yaml` + audit 快照机械生成（`[[IgnoredVulns]]`：
  id + reason + `effectiveUntil`：例外条目取所属分组 `review-by`，已知残余取生成日 + 90 天）。
  **不要手改 toml**；例外登记或快照变化后重跑生成器（vitest 的 `osv-config.test.ts` 会拦漂移）。
- **到期复红**：`effectiveUntil` 到期后 OSV 不再忽略该条，weekly 扫描复红 → 触发季度复核。
  续期必须重新按判据 ①②③ 复核，不许只为消红而续。
- **已知残余也要有条目**：进入 audit 快照的真实欠账（D7 前的 hbs 即此类，现已清零）也要投影
  一条带期限的忽略项，reason 指向 `pnpm-workspace.yaml` 文件尾的残余注释并写明「不属于接受登记」；
  否则 weekly 会被已知欠账长期打红，闸门很快就会被无视。快照为空时投影只来自
  `dependency-exceptions.yaml` 例外登记。
- **OSV 专属数据质量例外**：OSV 的 SEMVER 机器 range 可能与人读的
  `last_known_affected_version_range` 分叉 —— 典型是只有 `introduced`、没有 `fixed` 的段
  （如 GHSA-mp7h-j8pr-w35w 的 `<9.0.0` 段），扫描器会把已修复版本也报红。这类**不是接受
  登记**，不进 `dependency-exceptions.yaml`（判据 ①②③ 不成立），
  而是在生成器 `OSV_PACKAGE_OVERRIDES` 里登记、以 `[[PackageOverrides]]` 精确到包版本 +
  `effectiveUntil` 输出；版本变化或到期后自动重新评估，上游修正数据后删除。
- **PR 不跑 OSV**：PR 增量依赖已由 G2（`dependency-review`）守；OSV 的 PR 模式是目标分支 vs
  特性分支差集，与 G2 重复且更慢。weekly 才是跨源复核面。
- **SBOM 制品面**：`pnpm run sbom`（根脚本，值为 `pnpm sbom --sbom-format cyclonedx --prod
  --out sbom/sbom.cdx.json`；裸 `pnpm sbom` 是 pnpm 内置命令、必须自带 `--sbom-format`）
  产出运行时依赖的 CycloneDX 清单；`sbom/` 已 gitignore，可挂发版资产 / CI artifact。
  它是制品，不是门禁。
- **本地缺工具**：`pnpm walnut osv:scan` 在 PATH 上没有 osv-scanner 时 SKIP（退出码 3）并
  打印安装指引，不判红；CI 侧缺失则是红的（接线坏了，不能读成「没有漏洞」）。

安装通道选型（2026-12-08 调研）：本地用**官方 release 二进制**钉 `v2.8.0`
（`osv-scanner_SHA256SUMS` 校验；Windows `osv-scanner_windows_amd64.exe`、Linux
`osv-scanner_linux_amd64`）；CI 用官方 reusable workflow `@v2.8.0`（内部 action 与 Docker
镜像同版本）。`go install` 需要 Go 1.26.2+；winget / scoop / brew 版本可能滞后，只作便捷通道；
社区 npm 包装默认不用（非 Google 发布，多一层供应链面）。

相关：判据的原始出处是根 `dependency-exceptions.yaml` 与 `pnpm-workspace.yaml` 的 overrides
段注释；pnpm 的 catalog 与供应链防护见 [pnpm Catalog](./pnpm-catalog.md) 与
[pnpm-workspace.yaml 详解](./pnpm-workspace-config.md)。
