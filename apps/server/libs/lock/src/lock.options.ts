/**
 * murlock 5.2.3 全局行为选项（F2 修复本体；普通单测断言这里，真实 Redis 行为见 murlock.redis.spec.ts）。
 * - `autoExtend`：持有期间 watchdog 按 releaseTime/3 续期 → 长临界区不自然过期、同 key 并发仍互斥；
 * - `ignoreUnlockFail`：unlock.lua 返回 0（锁已过期/被删）只 warn，不让 MurLockException 在 finally
 *   里替换掉已完成的评估结果（旧配置 → RiskGuard fail-closed 40667）；真正的 Redis 命令错误不走该
 *   分支，仍抛出（fail-closed 保留）。
 * 详细取舍见移动端缺陷回归报告（verification-artifacts 下 mobile-defects-round2.md）。
 */
export const MURLOCK_LOCK_OPTIONS = {
  wait: 100,
  maxAttempts: 50,
  logLevel: 'warn',
  ignoreUnlockFail: true,
  failFastOnRedisError: false,
  blocking: true,
  autoExtend: true,
} as const
