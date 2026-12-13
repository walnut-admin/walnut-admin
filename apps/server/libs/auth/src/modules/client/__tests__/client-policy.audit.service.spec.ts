import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthClientPolicyAuditService } from '../client-policy.audit.service'

/**
 * R3-B2 策略脏行体检：只报告、不写库。
 * - 三类判据（非法 client_type / max_sessions<=0 / absolute_ttl_seconds<=0）分别计数；
 * - 只发 SELECT；runner 失败时返回 null。
 */
function createHarness() {
  const dataSource = {
    query: vi.fn(async (_sql: string) => [
      { realm: 'admin', client_type: 'bogus', max_sessions: null, absolute_ttl_seconds: null },
      { realm: 'admin', client_type: 'admin-web', max_sessions: 0, absolute_ttl_seconds: -1 },
      { realm: 'app', client_type: 'miniapp', max_sessions: 5, absolute_ttl_seconds: null },
      { realm: 'root', client_type: 'admin-web', max_sessions: null, absolute_ttl_seconds: null },
    ]),
  }

  const runner = {
    run: vi.fn(async (options: { task: () => Promise<number> }) => ({
      job: 'auditClientPolicyRows',
      lastRunAt: Date.now(),
      lastSuccessAt: Date.now(),
      lastDeleted: await options.task(),
      lastDurationMs: 1,
      consecutiveFailures: 0,
      dryRun: false,
      failed: false,
    })),
  }

  const service = new AuthClientPolicyAuditService(dataSource as never, runner as never)

  return { service, dataSource, runner }
}

afterEach(() => {
  delete process.env.AUTH_CLEANUP_DRY_RUN
})

describe('authClientPolicyAuditService', () => {
  it('四类脏行各自计数（realm / clientType / maxSessions / TTL）；合法行不报；只执行 SELECT', async () => {
    const h = createHarness()

    const discovered = await h.service.auditClientPolicyRows()

    // bogus 一行 + admin-web 一行（max_sessions 与 ttl 各计一次）+ 非法 realm 一行 = 3 行
    expect(discovered).toBe(3)
    expect(h.dataSource.query).toHaveBeenCalledTimes(1)
    expect(h.dataSource.query.mock.calls[0]?.[0]).toContain('SELECT')
    expect(h.dataSource.query.mock.calls[0]?.[0]).not.toContain('UPDATE')
    expect(h.dataSource.query.mock.calls[0]?.[0]).not.toContain('DELETE')
  })

  it('runner 失败 / 锁跳过：返回 null', async () => {
    const h = createHarness()
    h.runner.run = vi.fn(async () => ({
      job: 'auditClientPolicyRows',
      lastRunAt: Date.now(),
      lastSuccessAt: null,
      lastDeleted: 0,
      lastDurationMs: 1,
      consecutiveFailures: 1,
      dryRun: false,
      failed: true,
    })) as never

    await expect(h.service.auditClientPolicyRows()).resolves.toBeNull()
    expect(h.dataSource.query).not.toHaveBeenCalled()
  })
})
