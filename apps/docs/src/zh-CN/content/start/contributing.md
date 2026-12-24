---
docType: guide
owner: docs
---

# 文档怎么更新

> **定位**：新建、修改、合并、删除、归档文档前先看这一页；文档规范的唯一真源。
> **读者**：要在本仓改文档的人与 agent。
> **权威边界**：门禁行为以 `tooling/scripts/src/ci/check-doc-*.ts` 为准；本页写判据与流程。

## 一、先选类型，再决定放哪

类型由**生命周期**决定，不由主题决定。`docType` 写在 frontmatter，冻结区可按路径推导。

| 你要写的是                         | docType        | 放哪                                                                                          |
| ---------------------------------- | -------------- | --------------------------------------------------------------------------------------------- |
| 稳定结构 / 边界 / 不变量           | `architecture` | `content/monorepo/architecture`、`content/backend/architecture`、`content/shared/*` 的架构节  |
| 当前配置 / 接口 / 清单 / 模块参考  | `reference`    | `monorepo/`、`backend/`、`frontend/`、`shared/` 的参考页                                      |
| 跨端流程（登录、设备禁用、CAP 等） | `flow`         | `content/flows/`                                                                              |
| 错误码目录 / 三套端行为 / 证据     | `error-code`   | `content/errors/`                                                                             |
| 测试策略 / 门禁 / 真机 / 证据      | `testing`      | `content/testing/`                                                                            |
| 怎么读 / 怎么更新 / 怎么做         | `guide`        | `content/start/`，或专题章内显式标 `guide` 的 how-to 页（如 `dependencies/security/runbook`） |
| 方向 / 阶段 / 触发条件             | `roadmap`      | `content/roadmap/`                                                                            |
| 一次性执行计划                     | `plan`         | `content/plans/`（≤ 8 篇）                                                                    |
| 时点交付 / 验证 / 审计结论         | `report`       | `content/reports/`                                                                            |
| 评审快照                           | `review`       | `content/reports/review/`                                                                     |
| 决策记录（为什么）                 | `adr`          | `content/adr/NNNN-*.md`                                                                       |
| 外部调研 as-of                     | `research`     | `content/industry-research/`                                                                  |
| 冻结的过程文档                     | `archive`      | `content/archive/`（legacy：`component/`、`guide/`、`record/`）                               |

完整定义（读者 / 更新频率 / 稳定性 / 过期责任 / 字段）见 [文档类型与稳定性](/content/start/doc-types)。

## 二、更新「当前事实」（最常见）

1. 在**改代码的同一个 PR** 里改对应现行页；不要拖到「收口」。
2. 只改那一个家；别处若受影响，改成一句结论 + 链接。
3. 不写会腐烂的计数（包数 / bin 数 / 用例数 / 端点数）；必须写数字时写清口径（`commit` 或日期）。
4. 结构 / 不变量变化 → 新 ADR（或 lead 评审）→ 改 architecture → 改 reference。
5. 现状页用现在时；变化理由交给 ADR，读数交给 report。

## 三、新建一页的 5 步

1. 选 `docType`、目录、kebab-case 文件名；
2. 复制 [文档模板](/content/start/templates)；
3. 写 frontmatter：`docType` / `owner`（可选 `lastVerified`）；
4. 登记入口：`.vitepress/config/zh.ts` 的 sidebar，或可达的 section `index.md` 一行；
5. 跑门禁：`pnpm walnut lint:doc-norm --report`，再跑 `lint:docs-refs`、`lint:doc-ts`、`build:docs`。

新页从 0 违规起算：缺 `docType` / `owner`、历史字眼、文字墙、孤儿页都会直接被 `lint:doc-norm` 拦下（不走 baseline）。

## 四、什么时候合并 / 删除 / 归档

| 动作             | 判据                                                  | 做法                                                                                                 |
| ---------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **合并**         | 两页回答同一问题 / 大段互相复制 / 同一事实多个家      | 选最像「现行入口」的一页做家；别处改成一句结论 + 链接；旧页删除或改成 ≤10 行指针                     |
| **删除（默认）** | 计划完成、被取代、流水日志、一次性评估                | **默认删**（Git 历史即归档）；删前确认：结论已落到现行页 / ADR，没有开着的待办，入链已断             |
| **归档**         | 有「某个时点怎么判断 / 失败教训」价值，且无未闭环事项 | 移 `content/archive/`；顶部加归档说明；在 [归档索引](/content/archive/) 的「归宿」列写清现在该看哪页 |

**归档不是第二份现状**：归档原文不追改；有开着的待办时，先把待办抽到 [架构待办](/content/monorepo/architecture-todo) 或对应现行页，再归档。

## 五、历史字眼规则（现行页）

- **稳定章节硬门禁**：`content/monorepo/`、`content/backend/`、`content/frontend/`、`content/shared/` 的 `architecture` / `reference` 页默认 `stable`，历史词 / 过程词**零容忍**（`Round N`、日期串、`此前`、`曾`、`后来`、`旧版`、`当时`、`追记`、`WIP`、`未提交` 等）。出现即红（N10 `historyStable`），**不进 baseline、也不认 `history-ok`**；确属高频演进的页面写 `stability: iterating` + `stabilityReason` 退出硬门禁（仍受 baseline 约束）。
- 现行页（`architecture` / `reference` / `flow` / `error-code` / `testing` / `guide` / `roadmap`）**不写**：`Round N`、日期串（如 `2026-12-20`）、`本轮`、`上一轮`、`此前`、`曾经`、`后来`、`当时`、`旧版`、`旧实现`、`旧口径`、`追记`。
- 需要表达「以前是 X、现在是 Y」→ 只写现行是 Y；理由进 ADR，过程进 report / archive / Git 历史。
- 允许历史叙述的只有 `adr` / `research` / `review` / `report` / `archive` / `plan`（按 `docType` 判定，不按目录）。
- 非稳定页引用原文 / 测试证据确实要出现历史词 → 紧邻上一行写 `<!-- doc-norm: history-ok reason="引用原文" -->`；**没有 reason 的豁免会被拒**；稳定页没有这个出口（改写，或按 `iterating` 管理，或迁 report / archive / ADR）。
- 不要写 `追记`：事实变了就改现行页；决策变了就新 ADR，旧 ADR 标 `Superseded by` 或 `Partially superseded by`。

常见改写：

| 现在见到                 | 改成                                                                                                                 |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `Round7 已落地 Sign v2`  | 当前事实：请求签 v3-only（v3 / v3-pre；无版本模式、无 v2 回退），响应签 v3-only（`resp-v3`）；决策链 ADR 0054 / 0055 |
| `2026-12-16 追记：……`    | 删。仍成立的事实写回正文；来龙去脉进 ADR 或 report                                                                   |
| `此前使用 X，后来改为 Y` | 只写「现行使用 Y」；X 的去向写进 ADR 的 Alternatives considered                                                      |
| `本轮新增 / 上一轮补了`  | 删掉时间限定；现在时直接写能力本身                                                                                   |
| `旧实现 / 旧版接口`      | 仍需迁移 → 写迁移步骤（链 ADR）；否则删                                                                              |

**用词统一**：测试面与 UI 面叫「三套端」= Web+Desktop 共用一套 / 小程序 / APP；只有强调四个 `clientType` 时才写「四端」。

## 六、内容呈现（硬规则）

| 规则             | 阈值（非空白字符，除非另注）     | 为什么 / 怎么办                                                        |
| ---------------- | -------------------------------- | ---------------------------------------------------------------------- |
| 一段一件事       | 单段 ≤ 400 字                    | 首句给结论；超了拆段 / 表 / 清单 / 小节                                |
| 列表项不是段落   | 单项 ≤ 400 字                    | 长项改子表或拆小节                                                     |
| 表格不是文档     | 单元格 ≤ 250 字；整行 ≤ 500 字符 | 只留判据；说明移到格下或小节                                           |
| 一页一主题       | ≤ 800 行 且 ≤ 20,000 字          | 超了拆页；`error-code` / `testing` 可申请 `sizeException` 到 30,000 字 |
| 代码块短         | 单块 ≤ 80 行                     | 给文件路径 + 链接；只留最小可读片段                                    |
| 历史词           | 现行类 = 0                       | 见上一节                                                               |
| 不写会腐烂的计数 | —                                | 写判据；必须写时写清 `commit` / 日期口径                               |

**评审清单（不硬拦，但 PR 会被打回）**：

- 一屏一个主题：每个 H2 只回答一个问题，用「问题 / 结论」命名。
- 先结论：开头 1–2 句说清这篇回答什么、结论是什么；三行「定位 / 读者 / 权威边界」是推荐写法。
- 图优先：流程 / 状态机用 Mermaid（≤15 节点，图下 1 句结论）；对照 / 分支 / 矩阵用表；步骤用编号清单。
- 表格只放判据：不把解释句塞进单元格；说明放表下，长解释另起小节。
- 能用链接别复制：同一事实只在「家」页出现（见下表）。
- 结论不牢就明说：把「未验证 / 依赖外部 / 推测」集中到页尾「未验 / 边界」节。
- 状态要带「验证到哪」：`代码已落地，真机证据待补`，不要把「代码在」写成「已验证」。
- 不要用 `::: details` 藏 2,000 字段落：折叠不改变信息结构；该拆就拆、该迁就迁。

### 文档站交互增强（渲染层自动生效）

`.vitepress/plugins/doc-interactions.ts` 在渲染层把现行文档里的错误码、请求头、术语和 ADR 引用自动变成 SFC 组件（源 markdown 不用逐处改写）；截图与 Mermaid 由主题统一增强。

| 对象        | 自动行为                                                                                          | 手动写法 / 边界                                                              |
| ----------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 截图        | `.vp-doc` 内的 `![]()` 与 `<img>` 点击放大，可缩放 / 拖拽 / 全屏；Esc 或遮罩关闭                  | 小图标、badge 自动跳过；链接内图片保留跳转；`data-no-zoom` / `.no-zoom` 退出 |
| Mermaid     | 所有 `mermaid` 代码围栏自动带缩放 / 重置 / 复制 / 全屏工具栏；深浅主题切换重绘                    | 无需额外写法；复杂流程图优先用 Mermaid 并检查暗色主题                        |
| 错误码      | 现行稳定内容中已登记的五位业务码：hover / focus / click 显示流程、名称、用户侧表现与矩阵链接      | 只认错误码目录已登记的码；豁免区或特例写 `<WErrorCode code="40117" />`       |
| 请求头/术语 | 现行稳定内容中匹配到的请求头 / 响应头 / 术语自动 popover（方向、说明、相关链接）                  | 手动 `<WHeader name="X-Sign-Version" />`、`<WTerm id="aes-key" />`           |
| ADR 引用    | 全站未链接的 `ADR 0055` / `ADR-0055` 自动变成跳转链接（title 带标题与状态）；范围链两端、并列逐项 | 已有 markdown 链接保持原样；手写 `<WAdrRef code="0055" />` 走兜底映射        |

自动增强只在现行内容（`backend/`、`frontend/`、`shared/`、`flows/`、`errors/`、`testing/`、`monorepo/`、`start/`）生效；`archive/`、`plans/`、`reports/`、`industry-research/`、`roadmap/`、`adr/` 正文不自动包错误码 / 术语 / 头，但 ADR 引用链接全站生效。代码块、已有链接、标题、原始 HTML 与 URL 不处理；要停用一段自动增强，在正文独立一行写 `<!-- doc-interactions: off -->`（恢复用 `on`）；单个词原样显示可用 `<span v-pre>…</span>` 包住。

错误码字典由 `@walnut/error-presentation` 现算：改码表后运行 `node_modules/.bin/jiti.cmd apps/docs/.vitepress/data/sync-error-catalog.ts` 并提交 `.vitepress/data/error-codes.ts`；流程映射在 `flows.ts`，术语 / 请求头字典在 `terms.ts` / `headers.ts`。改组件或样式后跑 `pnpm -C apps/docs types:check`、`pnpm -C apps/docs build`，并在浅色 / 深色下各点一遍。

## 七、唯一现行入口表 {#canonical-homes}

同一个事实 / 规则 / 状态，只允许一个「家」；其它页只能一句结论 + 链接。

| 事实                               | 唯一现行入口                                                                           | 备注                                             |
| ---------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------ |
| 仓库全景 / 新东西放哪              | [Monorepo 架构地图](/content/monorepo/architecture)                                    | 新东西放哪的判据表                               |
| 后端分层 / Guard 链                | [后端架构](/content/backend/architecture)、[权限与安全](/content/backend/permissions/) |                                                  |
| 错误码语义                         | [错误码目录](/content/errors/)                                                         | 过渡期入口见该页                                 |
| 三套端错误行为                     | [错误码总览](/content/errors/)                                                         | 客户端策略表为代码真源                           |
| 认证 / 设备禁用流程                | [流程总览](/content/flows/)                                                            | 登录全流程、设备禁用                             |
| 测试策略 / 一推一测试 / 真机       | [测试总览](/content/testing/)                                                          | 门禁表本体在 `tooling/scripts/src/ci/prepush.ts` |
| 文档之家 / Markdown 唯一真源       | [Markdown 单一真源](/content/monorepo/markdown-source-of-truth)                        | 豁免类别、待迁移清单与 `lint:docs-home`          |
| 依赖安全治理（三档 / 门禁 / 操作） | [依赖安全总览](/content/dependencies/security/)                                        | 规则、操作手册、命令与可选 GitHub 适配分页       |
| 当前方向 / 阶段                    | [路线图总览](/content/roadmap/)                                                        | 不是批次流水                                     |
| 架构债                             | [架构待办](/content/monorepo/architecture-todo)                                        | 只留未关闭                                       |
| 决策理由                           | [ADR](/content/adr/)                                                                   | 不是现状                                         |
| 时点结论 / 证据                    | [报告](/content/reports/)                                                              | 写 as-of + 未验                                  |
| 外部调研                           | [行业调研](/content/industry-research/)                                                | 冻结                                             |
| 历史过程                           | [归档](/content/archive/) 或 Git 历史                                                  | 归档要看归宿                                     |
| 截图 / 视频                        | `apps/docs/src/public/media/` + manifest                                               | 命名与脱敏见错误码 / 流程章                      |

索引页不是第二份正文：`content.md`、各章 `index.md`、`plans/index.md` 只做导航 + 一句分工，不要再抄一遍状态表。

## 八、门禁

| 命令                          | 管什么                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------ |
| `pnpm walnut build:docs`      | 死链 + 构建（VitePress 内建）                                                              |
| `pnpm walnut lint:docs-refs`  | 反引号里的包名 / 仓库路径真实存在                                                          |
| `pnpm walnut lint:adr`        | ADR 编号 / Status 枚举 / 四小节 / index 双向对齐                                           |
| `pnpm walnut lint:doc-ts`     | 标 `ts` 的围栏块可解析                                                                     |
| `pnpm walnut lint:doc-budget` | 常驻上下文文件防膨胀（双向）                                                               |
| `pnpm walnut lint:doc-norm`   | docType / 历史词（稳定页 N10 硬门禁）/ 段落墙 / 巨表 / 页长 / 代码块 / 可达性 / plans 回潮 |
| `pnpm walnut lint:docs-home`  | docs 站外 Markdown 白名单：豁免类别 / 待迁移清单 / 违规；docs 站外新文档写这里会被拦       |

`lint:doc-norm` 对非稳定页采用 **baseline 棘轮**：存量违规记在 `tooling/scripts/src/ci/doc-norm-baseline.json`，`实际 > 基线` 才判红（新增违规）；改好存量后跑 `--write-baseline` 收紧。新页没有基线条目，从 0 起算。基线只许降，不允许为新违规加条目。**稳定页历史词（N10）不参与 baseline**：出现即红，没有豁免。只读读数是 `pnpm walnut lint:doc-norm --report`。

## 九、每个迭代的文档收口清单

- [ ] 本迭代改动的当前事实已写进唯一现行页（不是只写 report）
- [ ] 新增 / 改动的错误码：错误码目录 + 三套端行为 + 证据
- [ ] 新增 / 改动的认证或设备流程：流程页状态机 + 失败分支 + 三套端证据
- [ ] 新增 / 改动的测试 / 门禁：测试章与 `prepush.ts` / workflow 对得上
- [ ] 新决策有新 ADR；被取代的在旧 ADR 标 `Superseded` / `Partially superseded`；ADR 索引同步
- [ ] 计划：完成项从 `plans/` 删或压成 archive 摘要；未完成项更新状态；不新建总结页
- [ ] 验证快照（若保留）只放 `reports/`，写 as-of / 未验；不放 architecture / roadmap
- [ ] 删除 / 移动的页面：sidebar、index、入链已改；`pnpm walnut build:docs` 过
- [ ] 门禁：`lint:docs-refs` / `lint:adr` / `lint:doc-ts` / `lint:doc-budget` / `lint:doc-norm` / `build:docs`
- [ ] 不写会腐烂的计数；截图 / 视频脱敏；`public/media` 无孤儿、无超预算

## 十、FAQ

- **想记一下这迭代做了什么？** → `content/reports/` 写一篇结论（as-of / 未验），或留在 Git 提交里；不要进现行页。
- **旧计划要不要留？** → 默认删；只有「某个时点为什么、失败教训」值得留的，压成 ≤4,000 字 archive 摘要（走归宿列）。
- **ADR 能改吗？** → Accepted 后不改 Decision / Alternatives；后事用新 ADR，或在头部加 `Superseded by` / `Partially superseded by`；实现进度写现行状态页。
- **新页面一定要登记 sidebar 吗？** → 要；或由可达的 section index 收录（占位页按既有约定）。新栏目必须同时加 sidebar 与 nav。
- **能不能在现行页写一句「以前是……现在改成……」？** → 不写「以前」；只写现行；理由写 ADR。
- **`docType` 和实际内容不符？** → 改 frontmatter；混合区（`backend` / `monorepo` / `shared`）用 frontmatter 覆盖路径默认。
- **`lastVerified` 过期会红吗？** → 不会；只进月度报表，不自动删页。
- **基线太松了怎么办？** → 改好存量后跑 `pnpm walnut lint:doc-norm --write-baseline`，把基线收紧到当前读数。
- **稳定页里确实有必须保留的过程记录？** → 先改写成现行事实；过程与理由迁 ADR / report / archive；页面确属高频演进则写 `stability: iterating` + `stabilityReason`（退出 N10，仍受 baseline 约束）。
