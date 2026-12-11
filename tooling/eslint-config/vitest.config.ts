import { defineWalnutVitestConfig } from '@walnut/vitest-config'

// 本包是平铺布局（源码在包根，没有 `src/`），所以两处都显式覆盖：`include` 按平铺写，
// `coverageInclude: false`（规则由 RuleTester 驱动，从不跑覆盖率）。
export default defineWalnutVitestConfig({
  test: { include: ['*.test.ts'] },
  coverageInclude: false,
})
