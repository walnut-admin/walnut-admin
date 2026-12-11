/**
 * 文档字数预算：**常驻上下文**的几个文件不许无限膨胀。
 *
 * 为什么只给这几个文件定预算：它们不是「查了才看」的参考文档，而是**每次会话都要进上下文**的东西
 * —— 根 `AGENTS.md`、它的 shim `CLAUDE.md`、以及每个 app 的包级指引。参考文档越厚越好，
 * 常驻规则越薄越好；这条区别就是本门禁存在的全部理由。官方对单个指引的建议也是 ≤200 行。
 *
 * ## 两个方向都查（这是本门禁的设计要点）
 *
 */

import fs from 'node:fs'
import path from 'node:path'
import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

export interface DocBudget {
  /** 仓库相对路径 */
  file: string
  /** 字符数上限 */
  maxChars: number
  /** 为什么给它这个数 —— 这一列是给人看的，也是「凭什么」 */
  why: string
}

/**
 * 预算表。**改动这张表就是改门禁**，所以每条都写清楚「凭什么」。
 * 数字贴着现状留约 12% 余量（都落在上限的 88% 上下）；`pnpm lint:doc-budget` 会在用量掉到
 * 一半以下时要求你收紧它。
 *
 * 表里的数字是 **`readFileSync(utf8).length`（UTF-16 码元数）**，不是 PowerShell
 * `Get-Content -Raw` 的读数 —— 两者在本仓对不上（实测 `AGENTS.md`：Node 7521 / PS 8181，
 * 且行数 125 vs 67）。门禁用前者，所以校准也以它为准。
 *
 */
export const DOC_BUDGETS: readonly DocBudget[] = [
  {
    file: 'AGENTS.md',
    maxChars: 8700,
    why: '**每次会话都进上下文**的常驻规则。它是「只留纪律 + 指针」的那一份，细节都应该在文档站里；再涨就该往下挪。',
  },
  {
    file: 'CLAUDE.md',
    maxChars: 1400,
    why: '**只是一个 shim**（一行 `@AGENTS.md` 导入 + 为什么不能删的说明 + 历史指针）。给它预算的目的就是**把它钉死在 shim 形态**：谁往这里追加规则，这里会先红。2026-09-29 从 1250 调到 1400 —— 它已经贴到 99%，而那 145 字符的落差不是「快超了」，是「读数早就过期、没人发现」，所以这次按现状重新校准（≈88%）。',
  },
  {
    file: 'apps/docs/src/zh-CN/content/monorepo/index.md',
    maxChars: 2000,
    why: '文档站「架构」一节的着陆页。职责只是导航 + 两本账的分工说明，正文归 `architecture.md`（那份**不设**预算 —— 参考文档越厚越好）。',
  },
  {
    file: 'apps/admin/AGENTS.md',
    maxChars: 2500,
    why: 'admin 的包级常驻指引（别名、禁止隐式全局、组件与 store 约定、三个生成物）。它在 2026-09-29 移除 auto-import 时涨过一轮（多了「不许隐式全局」与「组件自动注册没有类型安全网」两条），上限从 1950 跟着调到 2500。',
  },
  {
    file: 'apps/miniapp/AGENTS.md',
    maxChars: 5250,
    why: '微信小程序的包级常驻指引。weapp-vite / wevu 的配置判据与实测约束（组件样式不产出、barrel 丢 slot、Wot UI 钉版与降级、请求层接缝）不看就会写错，所以留在这里；用法与发布流程在 README，实测证据在 MIGRATION-DECISIONS，不要再吸回本文件。',
  },
  {
    file: 'apps/docs/AGENTS.md',
    maxChars: 4600,
    why: '文档站的包级常驻指引 —— 比别的包级指引厚：本站特有的坑（死链边界、VitePress 的插值语法、会腐烂的计数、围栏语言、字数预算）都装在这一份里。',
  },
  {
    file: 'apps/server/AGENTS.md',
    maxChars: 6900,
    why: '**全仓最后一份被纳入预算的常驻指引**。它曾经 16150 字符 / 537 行（官方建议的 2.5 倍），2026-09-23 拆成「常驻规矩留本文件 + 参考型内容进文档站 `content/backend/` 五篇」后降了下来。给上限是为了**防止它再把参考内容吸回来** —— 新内容先问一句：这是每次会话都要进上下文的规矩，还是该放那五篇里？',
  },
]

/** 用量低于上限的这个比例 ⇒ 判定预算已过期 */
export const STALE_RATIO = 0.5

export interface BudgetFinding {
  file: string
  kind: 'over' | 'stale'
  message: string
}

export interface BudgetReport {
  file: string
  chars: number
  maxChars: number
  /** 用量占上限的百分比（四舍五入） */
  percent: number
}

/**
 * 评估预算。**纯函数**：只吃预算表与读取函数，用例直接喂它。
 * 返回 [发现的问题, 全部读数（含通过的，供打印]。
 */
export function evaluateBudgets(
  budgets: readonly DocBudget[],
  readText: (file: string) => string,
): [BudgetFinding[], BudgetReport[]] {
  const findings: BudgetFinding[] = []
  const reports: BudgetReport[] = []

  for (const budget of budgets) {
    const chars = readText(budget.file).length
    const percent = Math.round((chars / budget.maxChars) * 100)
    reports.push({ file: budget.file, chars, maxChars: budget.maxChars, percent })

    if (chars > budget.maxChars) {
      findings.push({
        file: budget.file,
        kind: 'over',
        message:
          `超预算 ${chars - budget.maxChars} 字符（${chars} / ${budget.maxChars}，${percent}%）。` +
          '处置：把细节挪去文档站，这一份只留纪律与指针；确实是常驻内容才调大上限。',
      })
    } else if (chars < budget.maxChars * STALE_RATIO) {
      findings.push({
        file: budget.file,
        kind: 'stale',
        message:
          `只用了预算的 ${percent}%（${chars} / ${budget.maxChars}）—— 这个上限已经约束不到任何东西了。` +
          '处置：把 `maxChars` 收紧到贴着现状（或写明为什么留这么多余量）。',
      })
    }
  }

  return [findings, reports]
}

export function main(): void {
  if (!fs.existsSync(path.join(REPO_ROOT, 'AGENTS.md'))) {
    throw new PreconditionError('找不到根 AGENTS.md —— 拒绝把「读不到东西」当绿灯')
  }

  const [findings, reports] = evaluateBudgets(DOC_BUDGETS, (file) =>
    fs.readFileSync(path.join(REPO_ROOT, file), 'utf8'),
  )

  out(`文档字数预算：${reports.length} 个常驻文件`)
  for (const r of reports)
    out(
      `  ${String(r.percent).padStart(3)}%  ${String(r.chars).padStart(6)} / ${String(r.maxChars).padEnd(6)}  ${r.file}`,
    )

  if (findings.length === 0) {
    line('ok', '都在预算内，且没有哪个预算已经失效')
    return
  }

  for (const f of findings)
    lineErr(
      'violation',
      `${f.file}  [${f.kind === 'over' ? '超上限' : '预算过期'}]\n    ${f.message}`,
    )
  err(`\n共 ${findings.length} 处。预算表在 tooling/scripts/src/ci/check-doc-budgets.ts。`)
  throw new ViolationError(`文档字数预算有 ${findings.length} 处问题（明细见上）`)
}
