import type { ZxcvbnFactory as ZxcvbnFactoryInstance } from '@zxcvbn-ts/core'

/**
 * 密码强度评估的按需入口：zxcvbn 只在 `Password` 传 `progress`（需要强度条）时才会被调用；
 * 此前顶层静态 import 会把 vendor-zxcvbn 带进登录首屏。首次评估才动态 import，成功后复用实例，
 * 并发共用同一 Promise，失败不缓存拒绝结果（下次输入可重试）。
 */
let zxcvbnInstance: ZxcvbnFactoryInstance | undefined
let zxcvbnLoading: Promise<ZxcvbnFactoryInstance> | undefined

async function loadZxcvbn(): Promise<ZxcvbnFactoryInstance> {
  if (zxcvbnInstance) return zxcvbnInstance

  zxcvbnLoading ??= import('@zxcvbn-ts/core').then(({ ZxcvbnFactory }) => {
    zxcvbnInstance = new ZxcvbnFactory()
    return zxcvbnInstance
  })

  try {
    return await zxcvbnLoading
  } catch (error) {
    zxcvbnLoading = undefined
    throw error
  }
}

export async function evaluatePasswordStrength(password: string) {
  const zxcvbn = await loadZxcvbn()
  return await zxcvbn.checkAsync(password)
}
