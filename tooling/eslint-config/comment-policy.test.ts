/**
 * `comment-rules.ts` 两条新规则的 RuleTester 正反语料。
 *
 * 重点：临时信息的误报面（P2P / P95 / 2048 / 稳定链接 / 版权年份）与注释分类
 * （文件头 / 函数文档 / 局部 // 组）的行数阈值。规则失效时 lint 可能仍然全绿。
 */
import { RuleTester } from 'eslint'
import { describe, it } from 'vitest'
import { commentMaxLines, noTemporaryComment } from './comment-rules.ts'

const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module' },
})

// 生成 n 行的块注释（n 含起止两行）
function block(lines: number): string {
  const body = Array.from({ length: lines - 2 }, (_, index) => ` * line ${index + 1}`)
  return ['/*', ...body, '*/'].join('\n')
}

// 生成 n 行的 JSDoc（n 含起止两行）
function jsdoc(lines: number): string {
  const body = Array.from({ length: lines - 2 }, (_, index) => ` * line ${index + 1}`)
  return ['/**', ...body, '*/'].join('\n')
}

/** 生成 n 行连续的 `//` 注释 */
function lineGroup(lines: number): string {
  return Array.from({ length: lines }, (_, index) => `// line ${index + 1}`).join('\n')
}

describe('no-temporary-comment —— 注释里不许有临时信息', () => {
  it('正反语料', () => {
    tester.run('no-temporary-comment', noTemporaryComment, {
      valid: [
        { code: '// P2P 互联、P95 延迟与 P99 分位都不是优先级标签' },
        { code: '// RSA 2048 与 AES 256 都不是年份' },
        { code: '// Batch 单独出现不算批次，第 5 章也不是批次号' },
        { code: '// D 日与 3D 渲染都不是决策编号' },
        { code: '// LINK: apps/docs/src/zh-CN/content/archive/2026-01-01-plan.md' },
        { code: '// 参考 https://example.com/2026/01/01/plan' },
        { code: '/** @default Copyright © 2020 Walnut Admin. All Rights Reserved. */' },
        { code: '/** Copyright © 2020-2024 Walnut Admin. All Rights Reserved. */' },
        { code: "const s = 'P0 AUTHZ-01 D24 第 5 批 2026-11-30'" },
        { code: '/* 稳定链接：apps/docs/src/zh-CN/content/adr/0012-toolchain-divergence.md */' },
        { code: '// review-by: 2027-03-10' },
        { code: '// review-by：2027-03-10' },
      ],
      invalid: [
        { code: '// P0 修复', errors: [{ messageId: 'temporary' }] },
        { code: '// P1-1 / P2-3', errors: [{ messageId: 'temporary' }] },
        { code: '// AUTHZ-01 收口', errors: [{ messageId: 'temporary' }] },
        { code: '// D24 决策', errors: [{ messageId: 'temporary' }] },
        { code: '// 第 5 批', errors: [{ messageId: 'temporary' }] },
        { code: '// 第 12 轮', errors: [{ messageId: 'temporary' }] },
        { code: '// 批次 3', errors: [{ messageId: 'temporary' }] },
        { code: '// Batch 3 迁移', errors: [{ messageId: 'temporary' }] },
        { code: '// Batch 12', errors: [{ messageId: 'temporary' }] },
        { code: '// 2026-11-30 拍板', errors: [{ messageId: 'temporary' }] },
        { code: '// 2026 年 12 月', errors: [{ messageId: 'temporary' }] },
        { code: '// 2026.1 版本', errors: [{ messageId: 'temporary' }] },
        { code: '// 2026', errors: [{ messageId: 'temporary' }] },
        { code: 'const a = 1 // P2', errors: [{ messageId: 'temporary' }] },
        { code: '/* D3、AUTHZ-09 与 2026-01-02 */', errors: [{ messageId: 'temporary' }] },
        { code: '// Copyright © 2020, fixed 2026-01-01', errors: [{ messageId: 'temporary' }] },
        { code: '// review-by 2027-03-10', errors: [{ messageId: 'temporary' }] },
      ],
    })
  })
})

describe('comment-max-lines —— 注释块行数上限', () => {
  it('正反语料', () => {
    tester.run('comment-max-lines', commentMaxLines, {
      valid: [
        { code: `${block(10)}\nconst a = 1` },
        { code: `${jsdoc(6)}\nfunction foo() {}` },
        { code: `const a = 1\n${lineGroup(3)}\nconst b = 2` },
        { code: `${lineGroup(10)}\nconst a = 1` },
        { code: `${jsdoc(7)}\n\nfunction foo() {}` },
        { code: `${jsdoc(6)}\nconst foo = () => {}` },
        { code: `class A {\n${jsdoc(6)}\n  foo() {}\n}` },
        { code: 'const a = /* fine */ 1' },
      ],
      invalid: [
        {
          code: `${block(11)}\nconst a = 1`,
          errors: [{ messageId: 'tooLong' }],
        },
        {
          code: `${jsdoc(7)}\nfunction foo() {}`,
          errors: [{ messageId: 'tooLong' }],
        },
        {
          code: `const a = 1\n${lineGroup(4)}\nconst b = 2`,
          errors: [{ messageId: 'tooLong' }],
        },
        {
          code: `${jsdoc(7)}\nconst foo = () => {}`,
          errors: [{ messageId: 'tooLong' }],
        },
        {
          code: `class A {\n${jsdoc(7)}\n  foo() {}\n}`,
          errors: [{ messageId: 'tooLong' }],
        },
        {
          code: `const obj = {\n${jsdoc(7)}\n  foo() {},\n}`,
          errors: [{ messageId: 'tooLong' }],
        },
        {
          code: `${jsdoc(7)}\nexport default () => {}`,
          errors: [{ messageId: 'tooLong' }],
        },
        {
          code: `function outer() {\n${block(11)}\n  const a = 1\n}`,
          errors: [{ messageId: 'tooLong' }],
        },
        {
          code: `const a = 1\n${lineGroup(4)}\nfunction foo() {}`,
          errors: [{ messageId: 'tooLong' }],
        },
      ],
    })
  })
})
