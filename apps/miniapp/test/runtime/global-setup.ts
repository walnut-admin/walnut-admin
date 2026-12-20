import { rm } from 'node:fs/promises'
import path from 'node:path'
import { APP_ROOT, buildRuntimeArtifact, RUNTIME_ARTIFACT_OUT_DIR } from './harness'

/**
 * vitest.runtime.config.ts 的 globalSetup：整轮 `test:runtime` 只编译一次产物（9 spec 复用）。
 * teardown 删除产物目录：下次 run 必定重编译；崩溃残留由 emptyOutDir 清。
 */
export default async function setupRuntimeArtifact(): Promise<() => Promise<void>> {
  const startedAt = performance.now()
  await buildRuntimeArtifact()
  const elapsedMs = Math.round(performance.now() - startedAt)
  console.info(
    `\n[miniapp runtime] 共享构建产物已编译一次（${elapsedMs}ms）；` +
      `全部 spec 复用：${path.join(APP_ROOT, RUNTIME_ARTIFACT_OUT_DIR)}\n`,
  )
  return async () => {
    await rm(path.join(APP_ROOT, RUNTIME_ARTIFACT_OUT_DIR), { recursive: true, force: true })
  }
}
