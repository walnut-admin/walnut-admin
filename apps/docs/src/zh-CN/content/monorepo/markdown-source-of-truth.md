---
docType: reference
owner: monorepo
---

# Markdown 单一真源：文档站是唯一产品文档之家

> **读这一页能回答**：哪些 Markdown 可以留在 `apps/docs/` 之外、为什么；新文档写哪；散落的文档怎么迁；`lint:docs-home` 怎么拦。
> **权威边界**：门禁实现是 `tooling/scripts/src/ci/check-docs-home.ts`；写文档的规范入口是 [文档怎么更新](/content/start/contributing)。本页是「文档之家」政策的唯一现行入口。

## 一、政策

- **唯一产品文档真源是文档站**：`apps/docs/src/zh-CN/content/**`（正文）、`apps/docs/src/public/media/**`（公开媒体与说明）、`apps/docs/` 下其余站点配置与说明。产品行为、架构、流程、错误码、测试手册、迁移结论、验收证据只在这里维护现行版本。
- **`apps/docs/` 外只允许两类 Markdown**：**永久豁免**（结构上必须与代码 / 资产 / 工具同目录、且不属于产品文档）与**待迁移**（有明确去向的工程文档，清单只减不增）。
- **其余一律违规**：`pnpm walnut lint:docs-home` 对白名单外的新 Markdown 直接报错。在包目录、测试目录或仓库根写产品 / 测试 / 迁移文档前，先问它是否属于下面的豁免类别。
- **包 / 模块级 README 是工程入口**：只写「这个包是什么、怎么跑、局部 API / 契约、指向文档站的链接」；跨模块规则、产品行为、测试手册、迁移决策写文档站。
- **一个事实一个家**：其他位置只给一句结论 + 链接，不复制现行页正文；设计 / 决策理由进 ADR，时点结论进 reports，历史过程进 archive 或 Git 历史。

## 二、分类表

### 2.1 永久豁免（按类别放行）

| 类别                 | 路径判据                                                                                                                      | 典型例子                                 | 为什么可以留在外面                                                |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------- |
| Agent 指引           | 任意目录的 `AGENTS.md` / `CLAUDE.md`                                                                                          | 根 `AGENTS.md`、`apps/server/AGENTS.md`  | 跨工具就近读取的常驻操作规则，不是产品文档                        |
| 发布历史             | 任意 `CHANGELOG.md`、根 `changelog-latest.md`                                                                                 | `apps/admin/CHANGELOG.md`                | 发版工具生成、按包分布；不是现行产品文档                          |
| 第三方 / 许可证      | `**/public/vendor/**`、任意 `license.md`                                                                                      | `apps/admin/public/vendor/cap/README.md` | 第三方逐字节资产与许可证必须随资产同目录                          |
| Agent skills         | `.claude/skills/**`                                                                                                           | `.claude/skills/be-check/SKILL.md`       | 由目录自动发现的技能定义                                          |
| changeset 工具       | `.changeset/**`                                                                                                               | `.changeset/README.md`                   | 发版工具配置说明                                                  |
| 仓库入口             | 根 `README.md`、`CONTEXT.md`、`TODO.md`                                                                                       | 根 `README.md`                           | GitHub 首屏 / 领域上下文指针 / 产品待办入口，入口本身在仓库根     |
| 资产来源说明         | `apps/admin/.svg/README.md`、`apps/miniapp/src/assets/wasm/README.md`                                                         | 同左                                     | 资产的产地、哈希与生成命令须与资产同目录                          |
| 历史草稿（明确留存） | `apps/server/TODO.md`                                                                                                         | 同左                                     | 原 server 仓草稿，已标注「非 backlog」并由用户决定作为历史留存    |
| 包 / 模块 README     | `packages/**`、`tooling/**`、`apps/server/libs/**`、`apps/server/{apps/worker,db,infra}/**` 的 README、`deploy/env/README.md` | `packages/business/request/README.md`    | 随包 / 模块评审与发布的局部 API、契约与使用入口；跨端规则写文档站 |

### 2.2 待迁移清单（只减不增）

以下文件仍在 `apps/docs/` 外，但每一组都有明确去向；`lint:docs-home` 只允许清单内文件，**新增条目必须同时改本表并说明为什么不能直接进文档站**。迁移完成一组就从 `PENDING_GROUPS` 与下表删掉一组。

| 组                  | 文件                                                                                                                             | 暂留原因                                              | 去向                                                                                                             |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `e2e-ops`           | `apps/e2e/README.md`、`apps/e2e/tests/journey/README.md`、`apps/e2e/tests/pages/README.md`、`apps/mobile-app/test/e2e/README.md` | E2E 操作手册与 project 用例说明                       | 并入 [E2E 测试](/content/testing/e2e-testing) 与 [真机与真实运行时验证](/content/testing/real-device) 后收成指针 |
| `app-readme`        | `apps/desktop/README.md`、`apps/miniapp/README.md`、`apps/mobile-app/README.md`、`apps/server/README.md`                         | 各端当前唯一较完整的说明                              | 迁入文档站对应端章节后收成短指针                                                                                 |
| `deploy-ops`        | `deploy/README.md`                                                                                                               | 部署手册与文档站 ci-cd / release / configuration 重叠 | 合并进文档站后收成短指针                                                                                         |
| `miniapp-migration` | `apps/miniapp/MIGRATION-DECISIONS.md`                                                                                            | D1–D28 决策与实测约束仍被 AGENTS / README / ADR 引用  | 迁 archive 或小程序架构页后删除                                                                                  |
| `api-test-register` | `apps/server/apps/api/test/api/DESIGN-ISSUES.md`、`DESIGN-ISSUES-ARCHIVE.md`、`ENDPOINTS.md`                                     | API 测绘底稿与设计问题台账，被 backend 模块页大量引用 | 迁入 docs 并把引用改成 docs 链接后删除                                                                           |
| `ai-design-notes`   | `apps/admin/src/components/Global/AI/docs/{business-design,composables,mode-view-transition}.md`                                 | Global/AI 组件的设计说明，文档站暂无对应 feature 页   | 迁 `frontend/features` 后删除                                                                                    |

### 2.3 违规（一律不许）

- 任何不在 2.1 / 2.2 的 Markdown：仓库根的临时说明、临时草稿目录、包内的 `TESTING.md` / `NOTES.md`、测试目录新增的专题笔记等。
- 被删文档复辟：例如在 `apps/miniapp/` 新增 `MIGRATION-PLAN.md`，或把已并入文档站的 testing 手册再抄一份到包目录。
- 判据只有一个：**是否在 `EXEMPT_RULES` 类别或 `PENDING_GROUPS` 显式清单里**。写不出类别理由，就写进文档站。

## 三、新文档放哪（决策树）

1. **现行事实 / 架构 / 参考** → 文档站 `content/{backend,frontend,shared,monorepo}/`；与代码改在同一个 PR。
2. **测试手册** → [测试总览](/content/testing/) 的对应页：夹具 / 隔离 / 账号矩阵 → [集成测试](/content/testing/integration-testing)，手工隔离栈 / 真机 → [真机与真实运行时验证](/content/testing/real-device)，证据地图 → [验证证据地图](/content/testing/verification-evidence)。
3. **流程 / 错误码** → `content/flows/`、`content/errors/`；**决策理由** → ADR；**时点结论** → `content/reports/`；**外部调研** → `content/industry-research/`；**历史过程** → `content/archive/` 或 Git 历史。
4. **产品待办** → 根 `TODO.md`（豁免入口）；**架构 / 工程债** → [架构待办](/content/monorepo/architecture-todo)；**方向** → `content/roadmap/`。
5. **新页面**：按 [文档怎么更新](/content/start/contributing) 的 5 步——`docType` / `owner`、登记 sidebar（`.vitepress/config/zh.ts`，由 config owner 统一改）与所在章 `index.md`、跑文档门禁。
6. **不要在包目录 / 测试目录写设计笔记**：草稿留本地或 PR 讨论，定稿进文档站、ADR 或删除；代码里只留 `// LINK` 指针。

## 四、迁移 / 合并 / 删除流程

1. **找家**：先在 [唯一现行入口表](/content/start/contributing#canonical-homes) 与各章 `index.md` 找对应真源页；两页回答同一问题就合并，不新建第二份。
2. **合并**：把仍独有且成立的内容改写进真源页（现行时态、不写日期 / 轮次）；重复与历史叙述不搬；相关页只留一句结论 + 链接。
3. **改入链**：`git grep` 旧路径，修文档与代码注释里的链接 / `// LINK`；sidebar 与 `index.md` 由 config owner 统一改。
4. **删旧页**：无待办、无独有内容后删除（Git 历史即归档）；确需保留旧 URL 的改成 ≤10 行指针页，否则不保留。
5. **清台账**：从 `check-docs-home.ts` 的 `PENDING_GROUPS` 与 `check-doc-refs.ts` 的 `ALLOWED_MISSING_PATHS` 移除对应条目；从 `doc-norm-baseline.json` 删掉旧路径。
6. **跑门禁**：`lint:docs-home`、`lint:docs-refs`、`lint:doc-norm`、`lint:doc-ts`、`lint:encoding`、`format:check`、`build:docs`（死链）。
7. **放指针**（仅确有外链的旧 URL）：≤10 行，一句「已并入 …」+ 新页链接；指针不写正文，标 `docType: archive` 以免被当成现行页。

## 五、如何避免散落

- **改代码的同一个 PR 改文档**：新增规则先在文档站找到唯一现行入口；找不到就新建并登记，而不是写在 README 里。
- **README 只做入口**：包 README 出现「多个页面才该讲的规则、测试矩阵、迁移决策」时，搬进文档站并把 README 收成指针。
- **门禁三道**：`lint:docs-home` 挡 docs 站外新增；`lint:docs-refs` 挡失效的包名 / 路径引用；`build:docs` 挡站内死链。
- **待迁移只减不增**：`PENDING_GROUPS` 是债务清单而不是许可清单；建议迁移顺序：测试 / 迁移文档（`e2e-ops` → `miniapp-migration` → `api-test-register`）→ 应用 README → AI 设计说明 → 部署手册。
- **不写「临时文档」**：没有「以后再收」的包内设计稿；草稿在 PR 描述里，正文只留现行页或 ADR。
- **引用不复制**：AGENTS / 代码注释 / 包 README 引用文档站时写路径或链接，不复述规则正文。

## 六、门禁 `lint:docs-home`

- **命令**：`pnpm walnut lint:docs-home`（bin `walnut-check-docs-home`，实现 `tooling/scripts/src/ci/check-docs-home.ts`）。
- **扫描面**：tracked ∪ untracked-not-ignored 的 `*.md`，排除 `apps/docs/` 目录；索引里已删除但盘上不存在的文件不算。
- **三档判据**：`EXEMPT_RULES`（永久豁免类别）→ 放行；`PENDING_GROUPS`（显式待迁移清单）→ 放行但计入待迁移；其余 → 违规并退出 1。
- **清单健康**：`PENDING_GROUPS` 里的文件若已删除 / 改名 → 报「清单腐化」，防止白名单只增不减。
- **正负测试**：`tooling/scripts/src/ci/__tests__/check-docs-home.test.ts` 覆盖豁免 / 待迁移 / 违规 / docs 站边界 / 清单腐化 / 真实仓库 0 违规。
- **接线**：命令表与 bin 已登记；是否进入 `prepush`、CI `quality`、发版电池以 `tooling/scripts/src/ci/prepush.ts`、`.github/workflows/ci.yml`、`tooling/release/src/release/steps.ts` 三处为准（与 `docs-refs` 相邻，由共享门禁表统一维护）。
- **处置**：违规 → 并入文档站或删除；确属非产品文档 → 在 `EXEMPT_RULES` 按类别加规则并写理由；待迁移 → 加 `PENDING_GROUPS` 并更新本页 2.2。

## 七、已清理 / 迁移台账

| 文件                                                            | 处置                         | 去向                                                                                              |
| --------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------- |
| `content/backend/testing.md`                                    | 删除，正文并入               | [集成测试](/content/testing/integration-testing)：目录约定、隔离 / 生命周期、账号矩阵、server-e2e |
| `content/monorepo/three-end-closed-loop-verification.md`        | 删除，正文并入               | [真机与真实运行时验证](/content/testing/real-device)：手工隔离栈、三件套、按端入口与工具边界      |
| `apps/miniapp/MIGRATION-PLAN.md`                                | 删除（迁移完成、纲要被取代） | 决策与实测约束保留在 `apps/miniapp/MIGRATION-DECISIONS.md`；纲要内容在 Git 历史                   |
| `apps/admin/src/components/Global/AI/docs/REVIEW.md`、`TODO.md` | 删除（过期评审 / 清单）      | 硬编码 `*_API_KEY` 规则已内联到 `apps/admin/AGENTS.md`；设计说明留在待迁移清单                    |
| `apps/admin/src/components/Business/README.md`                  | 删除（两行占位）             | 无独有内容                                                                                        |

## 相关

[文档怎么更新](/content/start/contributing) ｜ [文档类型与稳定性](/content/start/doc-types) ｜ [Monorepo 架构地图](/content/monorepo/architecture) ｜ [测试总览](/content/testing/) ｜ [验证证据地图与复现手册](/content/testing/verification-evidence)
