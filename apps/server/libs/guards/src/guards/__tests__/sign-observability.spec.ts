import { Logger } from '@nestjs/common'
import {
  WalnutAdminExceptionExpiredSignature,
  WalnutAdminExceptionInvalidSignature,
  WalnutAdminExceptionSessionKeyInvalid,
} from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { getSignFailureReason, SignGuardObserver, tagSignFailure } from '../sign-observability'

/**
 * 观测面回归：拒绝日志字段 / kid 归类、sign 指标 reason 分类（异常类型 / HTTP 码不变）。
 * 日志不写 raw / 签名 / 密钥 / query；只打 version / kid / 端 / endpoint。
 */

function setup() {
  const logger = { debug: vi.fn(), error: vi.fn(), log: vi.fn(), warn: vi.fn() }
  const recordSignRequest = vi.fn()
  const observer = new SignGuardObserver(
    logger as unknown as Logger,
    {
      recordSignRequest,
    } as never,
  )
  return { logger, recordSignRequest, observer }
}

function request(headers: Record<string, string> = {}, method = 'GET'): IWalnutAdminExpressRequest {
  return { method, url: '/w/v1/auth/keys', headers } as unknown as IWalnutAdminExpressRequest
}

describe('signGuardObserver：指标与 reason 归类', () => {
  it('tagSignFailure / getSignFailureReason 只认 Error 实例', () => {
    const error = tagSignFailure(
      new WalnutAdminExceptionExpiredSignature(),
      'missing_signing_material',
    )
    expect(getSignFailureReason(error)).toBe('missing_signing_material')
    expect(getSignFailureReason(new Error('plain'))).toBeUndefined()
    expect(getSignFailureReason('not-an-error')).toBeUndefined()
  })

  it('recordSuccess → success/ok 指标', () => {
    const { observer, recordSignRequest } = setup()
    observer.recordSuccess('2', 'admin-web')
    expect(recordSignRequest).toHaveBeenCalledWith({
      version: '2',
      clientType: 'admin-web',
      result: 'success',
      reason: 'ok',
    })
  })

  it('reject：先写摘要日志（kid 从信封解析）再记 rejected 指标', () => {
    const { observer, logger, recordSignRequest } = setup()
    const kid = 'e41615'
    observer.reject(
      request({ 'x-sign': `v2.${kid}.${'a'.repeat(64)}` }),
      'v2_disabled',
      '2',
      'admin-web',
      '/auth/keys',
      false,
    )
    expect(logger.warn).toHaveBeenCalledWith(
      `Sign guard reject: reason=v2_disabled version=2 kid=${kid} client=admin-web native=false endpoint=GET /auth/keys`,
    )
    expect(recordSignRequest).toHaveBeenCalledWith({
      version: '2',
      clientType: 'admin-web',
      result: 'rejected',
      reason: 'v2_disabled',
    })
  })

  it('reject：无 / 畸形 X-Sign → kid=-；空路径显示 /', () => {
    const { observer, logger } = setup()
    observer.reject(
      request({ 'x-sign': 'garbage' }, 'post'),
      'invalid_signature',
      '1',
      'admin-web',
      '',
      true,
    )
    expect(logger.warn).toHaveBeenCalledWith(
      'Sign guard reject: reason=invalid_signature version=1 kid=- client=admin-web native=true endpoint=POST /',
    )
  })

  it('v1/v2 失败：WeakMap 标记优先（缺 aesKey → missing_signing_material，日志仍 expired_or_time_window）', () => {
    const { observer, logger, recordSignRequest } = setup()
    const error = tagSignFailure(
      new WalnutAdminExceptionExpiredSignature(),
      'missing_signing_material',
    )
    observer.recordFailure(request(), error, '2', 'admin-web', '/auth/keys', false)
    expect(recordSignRequest).toHaveBeenCalledWith({
      version: '2',
      clientType: 'admin-web',
      result: 'rejected',
      reason: 'missing_signing_material',
    })
    expect(logger.warn).toHaveBeenCalledWith(
      'Sign guard reject: reason=expired_or_time_window version=2 kid=- client=admin-web native=false endpoint=GET /auth/keys',
    )
  })

  it('v1/v2 失败：40112 → invalid_signature；未知异常 → unknown 且不写 reject 日志', () => {
    const first = setup()
    first.observer.recordFailure(
      request(),
      new WalnutAdminExceptionInvalidSignature(),
      '1',
      'admin-web',
      '/auth/keys',
      false,
    )
    expect(first.recordSignRequest).toHaveBeenCalledWith({
      version: '1',
      clientType: 'admin-web',
      result: 'rejected',
      reason: 'invalid_signature',
    })
    expect(first.logger.warn).toHaveBeenCalledWith(
      'Sign guard reject: reason=invalid_signature version=1 kid=- client=admin-web native=false endpoint=GET /auth/keys',
    )

    const second = setup()
    second.observer.recordFailure(
      request(),
      new Error('cache down'),
      '2',
      'admin-web',
      '/auth/keys',
      false,
    )
    expect(second.recordSignRequest).toHaveBeenCalledWith({
      version: '2',
      clientType: 'admin-web',
      result: 'rejected',
      reason: 'unknown',
    })
    expect(second.logger.warn).not.toHaveBeenCalled()
  })

  it('v3 失败：reason 取异常 meta.reason；越窗统一 timestamp_out_of_window', () => {
    const { observer, logger, recordSignRequest } = setup()
    observer.recordFailure(
      request({ 'x-sign': `v3.sk1-AAAAAAAAAAAAAAAA.${'A'.repeat(86)}` }),
      new WalnutAdminExceptionSessionKeyInvalid({ meta: { reason: 'signature_invalid' } }),
      '3',
      'admin-web',
      '/auth/keys',
      false,
    )
    expect(recordSignRequest).toHaveBeenCalledWith({
      version: '3',
      clientType: 'admin-web',
      result: 'rejected',
      reason: 'signature_invalid',
    })
    expect(logger.warn).toHaveBeenCalled()

    observer.recordFailure(
      request(),
      new WalnutAdminExceptionExpiredSignature(),
      '3',
      'admin-web',
      '/auth/keys',
      false,
    )
    expect(recordSignRequest).toHaveBeenLastCalledWith({
      version: '3',
      clientType: 'admin-web',
      result: 'rejected',
      reason: 'timestamp_out_of_window',
    })
  })
})
