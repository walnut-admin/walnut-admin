import type { SyncRandomSource, WxRandomHost } from './random-pool'
import { createSyncRandomSource } from './random-pool'

export { createSyncRandomSource, RandomPoolError } from './random-pool'
export type { RandomPoolOptions, SyncRandomSource, WxRandomHost } from './random-pool'

export function createWxRandomHost(): WxRandomHost {
  return {
    getRandomValues(length) {
      return new Promise((resolve) => {
        try {
          if (typeof wx.getRandomValues !== 'function') {
            resolve(null)
            return
          }
          wx.getRandomValues({
            length,
            success: (result) => {
              const buffer = result?.randomValues
              if (!buffer || buffer.byteLength < length) {
                resolve(null)
                return
              }
              resolve(new Uint8Array(buffer.slice(0, length)))
            },
            fail: () => resolve(null),
          })
        } catch {
          resolve(null)
        }
      })
    },
  }
}

/**
 * 创建随机池。`ensureCapacity` 必须在任何会触发 wasm 同步随机的动作（OPAQUE start/finish）前 await。
 */
/** 运行期默认单例（跨模块共享同一池；测试构造自己的实例）。 */
let defaultSource: SyncRandomSource | null = null

export function getWxRandomSource(): SyncRandomSource {
  defaultSource ??= createSyncRandomSource(createWxRandomHost())
  return defaultSource
}
