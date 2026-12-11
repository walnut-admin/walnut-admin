import type { Logger } from '@nestjs/common'

/**
 * @description 收编「发起后不再等待」的 Promise：把 rejection 就地吞进日志，**绝不让它变成
 * @param promise 已在调用点发起的 Promise（或 thenable）
 * @param logger 记日志的 Logger（可省；省略时静默吞掉，只保证不崩进程）
 */
export function fireAndForget(
  promise: Promise<unknown> | PromiseLike<unknown>,
  logger?: Pick<Logger, 'error'>,
  context?: string,
): void {
  // `Promise.resolve` 兼容 thenable（不假设入参一定是原生 Promise）
  void Promise.resolve(promise).catch((error: unknown) => {
    if (!logger) return

    try {
      logger.error(
        `[fireAndForget] ${context ?? 'background task'} rejected`,
        error instanceof Error ? error.stack : String(error),
      )
    } catch {
      // 日志器自身异常必须就地吞掉：否则 .catch 处理器抛错 → 新的 unhandled rejection
    }
  })
}
