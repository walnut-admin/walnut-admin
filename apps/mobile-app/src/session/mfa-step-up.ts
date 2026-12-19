import type { StepUpRecord, StepUpTracker } from '@walnut/auth-sdk'
import type { KeyValueStorage } from './storage'
import { createStepUpTracker } from '@walnut/auth-sdk'
import { createBrowserStorage } from './storage'

/**
 * 客户端 MFA step-up 完成标记（F3-R）：AT 的 `mfaVerified` 是设备信任语义，`trusted=false` 的
 * TOTP 验证成功后轮换 AT 仍为 false（服务端靠 sid 级 verified 缓存放行），守卫不能据此把已测
 * 会话踢回登录。标记只存非凭据 `sid` + 验证后 AT 的 `exp`（对齐 verified 缓存 TTL）；verify 成功
 * 写入，同 sid refresh/冷启动命中；过期或 signout/新登录清除后 fail-closed。
 *
 * 实现委托 `@walnut/auth-sdk` 的 `createStepUpTracker`（sid + exp 解码 / 过期判断 / JSON 形状同旧），
 * 同一个 tracker 实例注入 `AuthClient`：`clearSession` / 登录提交会清标记，`markStepUpVerified` /
 * `isStepUpVerified` 走 SDK 会话状态。存储键与 wire 形状不变。
 */
export const MFA_STEP_UP_STORAGE_KEY = 'WALNUT_MOBILE_APP_MFA_STEP_UP'

export type MfaStepUpRecord = StepUpRecord

export function createMfaStepUpTracker(storage: KeyValueStorage): StepUpTracker {
  return createStepUpTracker({ storage, key: MFA_STEP_UP_STORAGE_KEY })
}

/** 应用单例：localStorage 持久化（写失败退化为内存态，见 storage.ts）。 */
export const mfaStepUpTracker = createMfaStepUpTracker(createBrowserStorage())
