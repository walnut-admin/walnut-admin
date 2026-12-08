/**
 * 仓库里的 `dependabot-triage-rule.txt` 与真源锁步（D2 的机械对账）。
 *
 * auto-triage 规则只能在 GitHub 网页创建、没有 API / IaC，所以这份文本是全仓唯一的复制源：
 * 丢了它，季度对账时只能重新推导「规则应该压哪些 GHSA」。它进仓后就必须防漂移 ——
 * 登记簿增减而忘了重跑 `--emit-triage-rule` 时，本用例红（否则 GitHub 侧规则会与
 * `audit.ignore` 分叉，漂移桶要等到下一次人工对账才看得见）。
 *
 * 同时钉住两条不变量：快照里的真实欠账**永不进**规则清单（必须保持 open），以及规则名 /
 * 动作 / 维护提示的固定措辞（网页端配置要照抄，措辞漂移等于操作手册漂移）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import { AUDIT_BASELINE_FILE, parseBaseline } from '../audit-gate.ts'
import {
  buildTriageRule,
  extractIgnoreEntries,
  TRIAGE_RULE_FILE,
  TRIAGE_RULE_NAME,
} from '../security-reconcile.ts'

const workspaceText = fs.readFileSync(path.join(REPO_ROOT, 'pnpm-workspace.yaml'), 'utf8')
const baselineText = fs.readFileSync(path.join(REPO_ROOT, AUDIT_BASELINE_FILE), 'utf8')
const ruleText = fs
  .readFileSync(path.join(REPO_ROOT, TRIAGE_RULE_FILE), 'utf8')
  .replaceAll('\r\n', '\n')

describe('dependabot-triage-rule.txt ↔ 真源', () => {
  it('文件内容与生成器输出逐字相等（登记簿变了没重跑就红）', () => {
    const expected = buildTriageRule(
      extractIgnoreEntries(workspaceText).map((entry) => entry.ghsa),
      parseBaseline(baselineText),
    )
    expect(ruleText).toBe(expected.text)
  })

  it('清单 = audit.ignore 去重升序，且不含任何快照 GHSA', () => {
    const baselineGhsas = new Set(parseBaseline(baselineText).map((entry) => entry.ghsa))
    const listed = ruleText
      .split('\n')
      .filter((textLine) => textLine.startsWith('ghsa_id: '))
      .map((textLine) => textLine.slice('ghsa_id: '.length))
    const expected = [...new Set(extractIgnoreEntries(workspaceText).map((entry) => entry.ghsa))]
      .filter((ghsa) => !baselineGhsas.has(ghsa))
      .sort((a, b) => a.localeCompare(b))
    expect(listed).toEqual(expected)
    for (const ghsa of baselineGhsas) expect(ruleText).not.toContain(`ghsa_id: ${ghsa}`)
  })

  it('规则名 / 动作 / 维护提示齐全（网页端照抄的固定措辞）', () => {
    expect(ruleText).toContain(`# 规则名：${TRIAGE_RULE_NAME}`)
    expect(ruleText).toContain('Dismiss alerts → indefinitely')
    expect(ruleText).toContain('重复键 = OR')
    expect(ruleText).toContain('编辑规则不重评')
  })
})
