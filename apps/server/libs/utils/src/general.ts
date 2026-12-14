import random from 'lodash/random.js'

// 嵌套对象 ↔ 扁平 path 已上收 `@walnut/utils/object-paths`（双端共用），此处保留旧导入面
export { objectToPaths } from '@walnut/utils/object-paths'
export type { ObjectToPathsOptions, PathRecord } from '@walnut/utils/object-paths'

export function generateVerifyCode(length = 6) {
  const start = Number.parseInt(
    `1${Array.from({ length: length - 1 })
      .fill('0')
      .join('')}`,
    10,
  )

  const end = Number.parseInt(`${Array.from({ length }).fill('9').join('')}`, 10)

  const code = random(start, end, false)

  return code
}

export async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export interface IRetryAsyncOptions {
  /** 总尝试次数（含首次），缺省 3 */
  attempts?: number
  /** 第 n 次失败后等待 n * delayMs；缺省 50ms，0 = 不等待（测试用） */
  delayMs?: number
  /** 每次失败后回调（调用方记录上下文）；最后一次失败也会回调 */
  onError?: (error: unknown, attempt: number) => void
}

/**
 * 轻量异步重试：只用于「失败可以安全重放」的幂等动作（缓存失效 / 版本 INCR）。
 * 最后一次失败会**抛出原始错误** —— 调用方必须记录/降级，不得静默吞掉。
 */
export async function retryAsync<T>(
  action: () => Promise<T>,
  options: IRetryAsyncOptions = {},
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 3)
  const delayMs = Math.max(0, options.delayMs ?? 50)

  let lastError: unknown

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await action()
    } catch (error) {
      lastError = error
      options.onError?.(error, attempt)

      if (attempt < attempts && delayMs > 0) {
        await sleep(delayMs * attempt)
      }
    }
  }

  throw lastError
}

/**
 * 去掉值为 `undefined` 的自有键（浅层）。
 * 真 PATCH 的 service 侧收尾：update DTO 用 `RealPartialType(..., { preserveAbsent: true })` 后，请求里没给的键保持 undefined；service 再把它们滤掉，让「未给列不进 UPDATE」成为结构性事实（不依赖 TypeORM 对 undefined 列的跳过行为）。
 * 显式 `null`（有意的清空）**保留** —— 只删 undefined。
 */
export function omitUndefined<T extends object>(source: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined),
  ) as Partial<T>
}
