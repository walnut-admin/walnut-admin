/**
 * standalone probe 用：给 `scripts/start-backend.ts` 补上 Playwright webServer 才会注入的
 * `backendEnvOverrides()`（DATABASE_PG_APP_PASS 等），否则 stage 启动闸会因引导口令拒绝启动。
 * 仅用于手动起 3001 跑 API 探针；常规 e2e 仍由 playwright.config.ts 的 webServer 管理。
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { backendEnvOverrides } from '../../scripts/env.ts'

// 从仓库根或 apps/e2e 运行都行：start-backend.ts 的 cwd 必须是 apps/e2e。
const E2E_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const child = spawn(process.execPath, ['scripts/start-backend.ts'], {
  cwd: E2E_ROOT,
  env: { ...process.env, ...backendEnvOverrides() },
  stdio: 'inherit',
})
child.on('exit', (code) => {
  process.exit(code ?? 0)
})
