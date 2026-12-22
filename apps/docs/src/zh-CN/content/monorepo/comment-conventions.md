---
docType: reference
owner: monorepo
---

# 注释规范

> **定位**：回答「注释写什么、写多长、哪些话不能写进注释」，以及这些规则怎么被机械检查。
> **读者**：改业务代码、配置与脚本的人。
> **权威边界**：规则实现在 `tooling/eslint-config/comment-rules.ts`；本页只解释判据与用法，
> 阈值有争议时改代码与用例，不要只改本页。

## 一、注释写「为什么 / 约束」

注释的价值不是复述代码在做什么，而是留下**代码本身看不出来的信息**：为什么这样写、
不能改成那样、踩过什么坑、依赖什么外部约束。能被类型、测试或命名表达的内容不写注释。

注释里**不写临时过程信息**：优先级编号（`P0` / `P1`…）、审查编号（`AUTHZ-01`）、
决策编号（`D24`）、批次 / 轮次（`第 5 批` / `批次 3` / `Batch 3`）、实施日期
（`2026-11-30` 或裸年份）。这些标记只对评审上下文有意义，几个月后就是噪声。

稳定资料用 `// LINK` 指路，路径相对仓库根：

```text
// LINK: apps/docs/src/zh-CN/content/monorepo/comment-conventions.md
```

链接指向的文档必须是**现行文档**（`apps/docs/src/zh-CN/content/**`）。如果一段背景三句话
说不完，就把它放进文档页，注释只留结论与 LINK。

## 二、三条注释规则

三条规则都挂在 `walnut-comment` 命名空间下，由三个 ESLint 预设共用，对所有被 lint 的
文件生效：配置文件里的注释也查临时信息，行数只统计 `//` 与 `/* */` 两种写法的注释。

| 规则                                  | 管什么                       | 默认阈值 |
| ------------------------------------- | ---------------------------- | -------- |
| `walnut-comment/no-emoji`             | 注释里不许有 emoji（纯文字） | 命中即报 |
| `walnut-comment/no-temporary-comment` | 注释里不许有临时编号与日期   | 命中即报 |
| `walnut-comment/comment-max-lines`    | 块注释与连续 `//` 组的行数   | 见下表   |

### 2.1 `no-temporary-comment`

命中面与收窄方式：

| 类别         | 命中形态                                   | 刻意不命中                                              |
| ------------ | ------------------------------------------ | ------------------------------------------------------- |
| 优先级标签   | `P0` / `P1` / `P21`                        | `P2P`（前后都是单词字符）、`P95` / `P99`（延迟百分位）  |
| 安全审查编号 | `AUTHZ-01`                                 | 普通单词里的 `AUTHZ`                                    |
| 决策编号     | `D1` / `D24`                               | 前后紧贴单词字符的 `D`（如 `3D` 渲染里的 D 后没有数字） |
| 批次 / 轮次  | `第 5 批`、`第 12 轮`、`批次 3`、`Batch 3` | 单独的「批次」「Batch」、`第 5 章`                      |
| 实施日期     | `2026-11-30`、`2026/11`、`2026 年 12 月`   | 稳定链接里的日期、版权声明里的年份                      |
| 裸年份       | `2026`、`2026.1`                           | `2048`（RSA 位数这类技术数值）、2000–2029 之外的数字    |

两种豁免是刻意的：

- **稳定链接**：`https://…` 与 `apps/docs/src/zh-CN/content/**` 路径会先被遮掉再匹配，
  归档文档路径里的日期不会误报；
- **版权年份**：`Copyright © 2020` 是法律声明，不是实施日期。

规则只查注释文本，不查字符串字面量；`const label = 'P0'` 不会命中。

### 2.2 `comment-max-lines`

行数是**注释原文的行数**（含 `/**` 与 `*/` 两行）。分类判据：

| 类型                | 判据                                                                  | 上限  |
| ------------------- | --------------------------------------------------------------------- | ----- |
| 文件 / 模块级块注释 | 块注释，或位于第一个语句前的 `//` 组                                  | 10 行 |
| 函数 / 方法注释     | 块注释紧邻（下一行）函数声明、方法、或函数表达式所在的变量 / 属性声明 | 6 行  |
| 局部 `//` 组        | 连续、独占一行的 `//` 注释；空行会断开分组                            | 3 行  |

补充约定：

- 行尾注释不参与分组（它本来就只有一行）；
- `<!-- -->` 这类非 JS 注释不参与行数检查；
- 块注释不紧邻函数时按文件 / 模块级算（10 行），不会按局部 3 行误杀类型与类的说明；
- 函数前面的 `//` 组仍按局部 3 行算 —— 函数文档推荐用 JSDoc / 块注释。

### 2.3 门禁级别

三条规则都是 `error`：注释面是硬门禁，新增命中会直接让 `pnpm lint` 失败。
不存在「先 warning 观察」的窗口；要放行只有改注释文本（或 `// LINK` 指路），
不要用 `eslint-disable` 藏债。

## 三、怎么跑

```bash
# 规则单测（RuleTester 正反语料；规则失效时 lint 可能仍然全绿）
pnpm --filter @walnut/eslint-config test

# 全仓 / 单包 lint（三条注释规则都是 error，命中即失败）
pnpm lint
pnpm --filter @walnut/server lint
pnpm lint:root

# 看改动文件的注释规则命中（error 会出现在输出里）
pnpm exec eslint path/to/changed-file.ts --format json

# 文件本身没有其它 warning 时，可用它当硬门禁
pnpm exec eslint path/to/changed-file.ts --max-warnings 0
```

注释与文档的**编码完整性**另由 `pnpm walnut lint:encoding` 守（三条注释规则都不查字节）：
它扫 tracked ∪ untracked 的文本文件，拦非法 UTF-8、BOM、NUL、`U+FFFD` 与典型 mojibake；
PowerShell 重定向 / 管道写中文造成的编码事故在这里红。判据与修法见命令表 `lint:encoding` 与报错输出。

oxlint **不实现**这几条规则：它们需要 `sourceCode.getAllComments()` 与 AST 邻接判断，
留在 ESLint 侧，与 `local/*`、`walnut-script/*` 的归属一致。

## 四、存量清理顺序（已完成）

注释面的存量已按「安全相关优先、测试与工具链随后」清完；当前规则为 `error`，
新增命中会直接失败。以后再遇到同类清理，沿用以下顺序，每批只改注释文本：

1. **auth / guards**：`apps/server/libs/auth`、`apps/server/libs/guards`、
   `apps/server/libs/identity`，以及 `apps/server/apps/api/src/modules/auth`；
2. **其余 server libs** 与 `apps/server/apps/api/src`；
3. **工具链**：`tooling/scripts` 的 CI 检查、`tooling/release`、根配置；
4. **前端与包**：`apps/miniapp`、`apps/admin`、`packages/**`；
5. **测试与生成物手写部分**：`apps/server/apps/api/test`、`packages/generated/api-types` 的非生成文件。

改写口径：

- 优先级 / 审查 / 决策编号改成**稳定的语义**（「安全审查发现：…」「架构约束：…」），
  需要保留来龙去脉时链到 ADR 或现行文档；
- 日期删掉；确实需要时间语义时写「当前版本」而不是某一天；
- 超长背景说明把「为什么」压缩到阈值内，细节移进文档页并留 `// LINK`；
- 不要用 `eslint-disable` 绕过：这三条规则没有 autofix，disable 只会把债务藏起来。

清零判据已达成：`pnpm lint` 不再出现这两条规则的命中；后续新增即失败。

## 五、规则开发约束

- 规则与用例在 `tooling/eslint-config/comment-rules.ts` 与
  `tooling/eslint-config/comment-policy.test.ts`；
- 新增命中模式必须同时补正例（不该报）与反例（该报），尤其是容易误杀的技术词；
- 稳定的 ADR / 文档链接与版权年份是明确的豁免面，改正则时不要顺手删掉；
- 三个预设共用同一段 `commentPolicyConfig()`，改一处即全仓生效；漏掉预设的验证方式是对
  该包跑一次 lint，看规则是否出现在输出里。

## 相关文档

- [ESLint 配置](./eslint) —— 预设结构与本地规则归属
- [文档规范](./doc-conventions) —— 新文档放哪、要过哪些门禁
- [ADR 索引](../adr/index.md) —— 稳定决策链接的落点
