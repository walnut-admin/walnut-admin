import { describe, expect, it } from 'vitest'
import { cjsDefault } from '../cjs-interop'

/**
 * `cjsDefault` 的两种真实形态（ESM P1 互操作面）：
 * 1) Node ESM 消费 tsc 编译的 CJS：default 导入 = `module.exports`，类在 `.default` 上；
 * 2) Vite / Vitest / SWC 先按 `__esModule` 解一层：拿到的已经是类本身（没有 `.default`）。
 * 两种形态必须收敛到同一个构造函数，且**只解一层**。
 */

class FakeSdkClient {
  readonly marker = 'real-client'
}

describe('cjsDefault：CJS 默认导出互操作', () => {
  it('有 .default（Node ESM 形态）：返回 .default', () => {
    const moduleExports = { default: FakeSdkClient, __esModule: true }

    expect(cjsDefault<typeof FakeSdkClient>(moduleExports)).toBe(FakeSdkClient)
  })

  it('没有 .default（已解包形态）：原样返回入参', () => {
    expect(cjsDefault<typeof FakeSdkClient>(FakeSdkClient)).toBe(FakeSdkClient)
  })

  it('default 为 undefined（tsc 的 exports.default 未赋值的中间态）：退回模块对象', () => {
    const moduleExports: { default?: typeof FakeSdkClient } = { default: undefined }

    expect(cjsDefault<typeof FakeSdkClient>(moduleExports)).toBe(moduleExports)
  })

  it('只解一层：.default.default 不会被递归剥开', () => {
    const inner = { default: FakeSdkClient }
    const moduleExports = { default: inner }

    expect(cjsDefault<typeof inner>(moduleExports)).toBe(inner)
  })
})
