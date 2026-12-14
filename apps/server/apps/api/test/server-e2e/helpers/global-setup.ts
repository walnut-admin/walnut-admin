import process from 'node:process'
import { setupServerE2E, teardownServerE2E } from './setup'

/**
 * vitest globalSetup：一轮一个真实 server 子进程 + 一套隔离 PG/Redis。
 * 用 globalSetup 而非 beforeAll：worker 的 `process.env` 必须在 spec 模块 import 前
 * 带上 run 身份（与集成套同一套「主进程生成、worker 只读」的传递方式）。
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
  const state = await setupServerE2E({
    // eslint-disable-next-line turbo/no-undeclared-env-vars -- 只影响本地调试输出的进程级开关，不参与 turbo 缓存
    verbose: process.env.SERVER_E2E_VERBOSE === '1',
  })

  return async () => {
    await teardownServerE2E(state)
  }
}
