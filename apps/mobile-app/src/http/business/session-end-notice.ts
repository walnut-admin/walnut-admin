import type { SessionEndNotice } from '@walnut/error-presentation'
import { describeSessionEndNotice, SESSION_END_CODES } from '@walnut/error-presentation'
import {
  isMobileSessionTerminal,
  readMobileErrorShape,
  resolveMobileErrorPresentation,
} from './error-presentation'

/**
 * 40102 + revokeReason 等会话终态原因 → 登录页一次性 banner（mobile-app）。
 * 映射只有一份：`describeSessionEndNotice(meta, code)`；这里只记内存态 / 展示一次 / 清掉，
 * 不写 URL、不落盘、不打日志。onSessionExpired 与 call() 错误出口都走 remember（幂等）；
 * present:false（rotate / rotation_in_progress）与 deviceBanned（设备页）不记。
 * 登录页 onMounted 消费一次并订阅晚到 notice；登录成功 / 关闭即清。
 */
let pending: SessionEndNotice | null = null
const listeners = new Set<(notice: SessionEndNotice) => void>()

export interface MobileSessionEndNoticeInput {
  code?: number
  meta?: Record<string, unknown>
  msg?: string
}

/** 依据 resolver 判定是否终态原因并记录；返回记录的 notice（非终态 / rotate / deviceBanned → null）。 */
export function rememberMobileSessionEndNotice(
  input: MobileSessionEndNoticeInput,
): SessionEndNotice | null {
  const { code, meta } = input
  if (code === undefined || !SESSION_END_CODES.includes(code)) return null

  const resolution = resolveMobileErrorPresentation(code, {
    ...(meta === undefined ? {} : { meta }),
  })
  // 只有 resolver 判为「落登录页 + 终端」的才记；40102+deviceBanned（设备页）、rotate（silent）不记。
  if (!isMobileSessionTerminal(resolution)) return null

  const notice = describeSessionEndNotice(meta, code)
  // 端不得展示 present:false（rotate 并发宽限 / rotation_in_progress）。
  if (!notice.present) return null

  pending = notice
  for (const listener of [...listeners]) {
    try {
      listener(notice)
    } catch {
      // 页面监听异常不能影响终态收口 / 错误抛出。
    }
  }
  return notice
}

/** 从已抛出的错误（含 meta）兜底记录（fetch-client 错误出口用）。 */
export function rememberMobileSessionEndNoticeFromError(error: unknown): SessionEndNotice | null {
  const shape = readMobileErrorShape(error)
  if (shape === null) return null
  return rememberMobileSessionEndNotice({
    code: shape.code,
    ...(shape.meta === undefined ? {} : { meta: shape.meta }),
  })
}

/** 读取并清空（登录页 `onMounted` 一次性消费）。 */
export function consumeMobileSessionEndNotice(): SessionEndNotice | null {
  const notice = pending
  pending = null
  return notice
}

/** 只读（测试 / 诊断；不消费）。 */
export function peekMobileSessionEndNotice(): SessionEndNotice | null {
  return pending
}

/** 登录页订阅晚到的原因（onSessionCleared 导航可能先于记录完成）；回调里应自行 consume / ack。 */
export function subscribeMobileSessionEndNotice(
  listener: (notice: SessionEndNotice) => void,
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 登录成功 / 用户关闭 banner：丢弃尚未展示的原因。 */
export function clearMobileSessionEndNotice(): void {
  pending = null
}

/** 测试用：清空内存态与订阅。 */
export function resetMobileSessionEndNoticeForTests(): void {
  pending = null
  listeners.clear()
}
