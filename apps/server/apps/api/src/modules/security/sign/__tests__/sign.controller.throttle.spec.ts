import { THROTTLE_SERVICE_KEY } from '@walnut-server/guards'
import { SecuritySignSettingService } from '@walnut-server/security/sign/sign.setting.service'
import { describe, expect, it } from 'vitest'

import { SecuritySignController } from '../sign.controller'

/**
 * SEC-5：`POST /security/sign/challenge` 的前置限流接线（元数据 + 配置值）。
 * 运行时行为（20 次/60s per realIp → 42900）见 `test/api/security/sign-challenge-throttle.api-spec.ts`；
 * 这里钉住「只有 challenge 挂桶、目标类可被全局 Throttler 解析、值/TTL 不漂移」。
 */
const proto = SecuritySignController.prototype

function handlerOf(name: keyof typeof proto) {
  const descriptor = Object.getOwnPropertyDescriptor(proto, name)
  if (descriptor === undefined) {
    throw new Error(`missing handler: ${String(name)}`)
  }
  return descriptor.value as () => unknown
}

describe('securitySignController：SEC-5 challenge 限流装饰器接线', () => {
  it('getChallenge 挂 @WalnutAdminDecoratorThrottle(SecuritySignSettingService)', () => {
    expect(Reflect.getMetadata(THROTTLE_SERVICE_KEY, handlerOf('getChallenge'))).toBe(
      SecuritySignSettingService,
    )
  })

  it('initial / aes-key / reset 不挂全局 IP 桶（仅 challenge 限流，避免误伤正常握手重试）', () => {
    for (const name of ['initial', 'getAesKey', 'reset'] as const) {
      expect(Reflect.getMetadata(THROTTLE_SERVICE_KEY, handlerOf(name)), name).toBeUndefined()
    }
  })

  it('限流配置：20 次 / 60s（per realIp + 共享 Redis；TTL 即封禁窗口）', async () => {
    const service = new SecuritySignSettingService()
    await expect(service.getThrottleLimit()).resolves.toBe(20)
    await expect(service.getThrottleTtl()).resolves.toBe(60)
    expect(SecuritySignSettingService.CHALLENGE_THROTTLE_LIMIT).toBe(20)
    expect(SecuritySignSettingService.CHALLENGE_THROTTLE_TTL_SECONDS).toBe(60)
  })
})
