import type { IPolicyRuntimeResolution } from '@walnut-server/const/app/policy-runtime'
import { describe, expect, it, vi } from 'vitest'
import {
  POLICY_RUNTIME_CACHE_TTL_MS,
  PolicyCenterRuntimeCache,
} from '../policy-center-runtime.cache'

function resolution(key: string, version: number): IPolicyRuntimeResolution {
  return {
    key,
    configuredMode: 'enforce',
    effectiveMode: 'enforce',
    expired: false,
    source: 'policy-center',
    version,
    readFailed: false,
    invalid: false,
    previewAllowed: true,
    candidateValue: { version },
    note: null,
  }
}

describe('policyCenterRuntimeCache：实例级缓存 / 事件失效 / 重连兜底 / 2s TTL', () => {
  it('读写在 TTL 内命中，超过 TTL 回源', () => {
    const cache = new PolicyCenterRuntimeCache()
    cache.write('auth.risk.thresholds', resolution('auth.risk.thresholds', 1), 1000)

    expect(cache.read('auth.risk.thresholds', 1000 + POLICY_RUNTIME_CACHE_TTL_MS)?.version).toBe(1)
    expect(
      cache.read('auth.risk.thresholds', 1000 + POLICY_RUNTIME_CACHE_TTL_MS + 1),
    ).toBeUndefined()
  })

  it('handlePolicyChanged：按 key 失效；缺省 / 空 key = 整表失效', () => {
    const cache = new PolicyCenterRuntimeCache()
    cache.write('a', resolution('a', 1))
    cache.write('b', resolution('b', 1))

    cache.handlePolicyChanged({ key: 'a' })
    expect(cache.read('a')).toBeUndefined()
    expect(cache.read('b')?.version).toBe(1)

    cache.handlePolicyChanged({})
    expect(cache.read('b')).toBeUndefined()

    cache.write('a', resolution('a', 2))
    cache.handlePolicyChanged()
    expect(cache.read('a')).toBeUndefined()
  })

  it('重连回调清空全部缓存（断线期间漏过的策略变更不会长期陈旧）', () => {
    let reconnect: (() => void) | undefined
    const bus = {
      registerReconnectHandler: vi.fn((handler: () => void) => {
        reconnect = handler
        return vi.fn()
      }),
    }
    const cache = new PolicyCenterRuntimeCache(bus as never)
    cache.onModuleInit()
    expect(bus.registerReconnectHandler).toHaveBeenCalledOnce()

    cache.write('auth.risk.thresholds', resolution('auth.risk.thresholds', 1))
    reconnect?.()
    expect(cache.read('auth.risk.thresholds')).toBeUndefined()
    cache.onModuleDestroy()
  })

  it('多个缓存实例互相隔离（不再模块级共享）', () => {
    const a = new PolicyCenterRuntimeCache()
    const b = new PolicyCenterRuntimeCache()
    a.write('k', resolution('k', 1))
    expect(b.read('k')).toBeUndefined()
  })
})
