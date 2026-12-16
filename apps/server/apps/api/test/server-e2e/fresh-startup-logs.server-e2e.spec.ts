import { describe, expect, it } from 'vitest'
import { readServerE2eStartupLog } from './helpers/setup'

/**
 * AU-25 / OBS-01：全新隔离 PG（迁移 + seed 后空 `sys_policy_value`）的首次启动日志。
 * server-e2e 子进程刻意关闭 bootstrap 预热（`WORKER_STANDALONE=true` +
 * `WALNUT_ADMIN_BOOTSTRAP_TASKS=off`），即「预热前/独立 worker 未起」的最坏启动态：
 * 启动诊断不得因为 settings 缓存尚未预热而打 cache-missing / undefined JSON 告警。
 * 带预热的真实冷缓存启动由 integration spec
 * `fresh-startup-preheat.api-spec.ts` 覆盖（真实隔离 PG/Redis + bootstrap 开启）。
 * 不抑制错误日志：仅校验 settings 缓存相关告警/错误消失。
 */
describe('fresh DB 首次启动日志（AU-25 / OBS-01）', () => {
  it('无 settings cache 缺失告警 / undefined JSON.parse 错误，启动完整完成', async () => {
    const logs = readServerE2eStartupLog()
    expect(logs.length).toBeGreaterThan(0)
    expect(logs).not.toContain('"undefined" is not valid JSON')
    expect(logs).not.toContain('[AppSettings] cache value missing')
    expect(logs).not.toContain('[AppSettings]')
    // 启动日志快照确实覆盖到完整启动末端（不是空日志/截断误绿）
    expect(logs).toContain('Nest application successfully started')
    expect(logs).toContain('[AuthConfig]')
    expect(logs).toContain('[AuthKeys]')
    // [Instance] 启动摘要每个进程只打一次（按摘要正文计数；日志 context 也含 [Instance]）
    expect(logs.match(/\[Instance\] id=/g) ?? []).toHaveLength(1)
  })
})
