/**
 * 倒计时 hook 已迁入 `@walnut/ui-composite`（P2b：VerifyCode 是 composite 成员，
 * 不能再依赖 admin 的 ButtonRetry 包装）。admin 侧保留这条 re-export 供 ForceQuit
 * 继续使用（ButtonRetry 包装 2026-12 B1 已整目录迁入 composite）；持久化键仍是
 * `AppConstPersistKey.COUNTDOWN`（`'COUNTDOWN_MAP'`）的值，两边读写同一份存储。
 */
export { useCountdownStorage } from '@walnut/ui-composite/hooks/useCountdown'
