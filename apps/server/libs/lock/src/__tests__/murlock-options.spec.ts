import { describe, expect, it } from 'vitest'
import { MURLOCK_LOCK_OPTIONS } from '../lock.options'

/**
 * F2 回归：冷设备首次风险评估耗时超过旧 200ms TTL 时，murlock 的 unlock.lua 返回 0，
 * 默认配置会把 `MurLockException` 抛到 RiskGuard → fail-closed 40667。
 *
 * 修复由两条**装配契约**共同承担（真实 Redis 行为见 murlock.redis.spec.ts）：
 * - `autoExtend`：持有期间 watchdog 续期，长临界区不会自然过期 → 同 key 并发仍互斥；
 * - `ignoreUnlockFail`：万一锁仍丢失（TTL 到 / 被删），释放失败只 warn，不覆盖已完成的业务结果。
 * 这里钉死值，防止有人「顺手」调回默认值让 40667 复发。
 */
describe('murlock 装配选项 · F2（unlock 失败不得覆盖成功评估）', () => {
  it('开启 autoExtend：临界区超过 releaseTime 也会续期，并发互斥不因 TTL 过期丢失', () => {
    expect(MURLOCK_LOCK_OPTIONS.autoExtend).toBe(true)
  })

  it('开启 ignoreUnlockFail：unlock.lua 返回 0 不再把成功结果替换成 MurLockException', () => {
    expect(MURLOCK_LOCK_OPTIONS.ignoreUnlockFail).toBe(true)
  })

  it('保留阻塞排队语义与 Redis 故障 fail-closed：blocking / failFastOnRedisError 口径不变', () => {
    expect(MURLOCK_LOCK_OPTIONS.blocking).toBe(true)
    expect(MURLOCK_LOCK_OPTIONS.failFastOnRedisError).toBe(false)
    expect(MURLOCK_LOCK_OPTIONS.wait).toBe(100)
    expect(MURLOCK_LOCK_OPTIONS.maxAttempts).toBe(50)
  })
})
