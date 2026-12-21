import { Logger } from '@nestjs/common'
import {
  WalnutAdminExceptionExpiredSignature,
  WalnutAdminExceptionSessionKeyInvalid,
} from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { SignGuardObserver } from '../sign-observability'

/**
 * 观测面回归（请求签 v3-only）：拒绝日志字段 / kid 归类、sign 指标 reason 分类。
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
  it('recordSuccess → success/ok 指标', () => {
    const { observer, recordSignRequest } = setup()
    observer.recordSuccess('3', 'admin-web')
    expect(recordSignRequest).toHaveBeenCalledWith({
      version: '3',
      clientType: 'admin-web',
      result: 'success',
      reason: 'ok',
    })
  })

  it('reject：先写摘要日志（kid 从 v3 / v3-pre 信封解析）再记 rejected 指标', () => {
    const { observer, logger, recordSignRequest } = setup()
    const kid = 'sk1-AAAAAAAAAAAAAAAA'
    observer.reject(
      request({ 'x-sign': `v3.${kid}.${'A'.repeat(86)}` }),
      'unsupported_version',
      '2',
      'admin-web',
      '/auth/keys',
      false,
    )
    expect(logger.warn).toHaveBeenCalledWith(
      `Sign guard reject: reason=unsupported_version version=2 kid=${kid} client=admin-web native=false endpoint=GET /auth/keys`,
    )
    expect(recordSignRequest).toHaveBeenCalledWith({
      version: '2',
      clientType: 'admin-web',
      result: 'rejected',
      reason: 'unsupported_version',
    })
  })

  it('reject：无 / 畸形 X-Sign → kid=-；空路径显示 /', () => {
    const { observer, logger } = setup()
    observer.reject(
      request({ 'x-sign': 'garbage' }, 'post'),
      'unsupported_version',
      'missing',
      'admin-web',
      '',
      true,
    )
    expect(logger.warn).toHaveBeenCalledWith(
      'Sign guard reject: reason=unsupported_version version=missing kid=- client=admin-web native=true endpoint=POST /',
    )
  })

  it('v3-pre 信封也能解析 kid', () => {
    const { observer, logger } = setup()
    const kid = 'pk1-BBBBBBBBBBBBBBBB'
    observer.reject(
      request({ 'x-sign': `v3.${kid}.${'A'.repeat(86)}` }),
      'preauth_envelope_invalid',
      '3',
      'admin-web',
      '/auth/mfa/status',
      false,
    )
    expect(logger.warn).toHaveBeenCalledWith(
      `Sign guard reject: reason=preauth_envelope_invalid version=3 kid=${kid} client=admin-web native=false endpoint=GET /auth/mfa/status`,
    )
  })

  it('v3 失败：reason 取异常 meta.reason；越窗统一 timestamp_out_of_window；未知异常 → unknown', () => {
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

    observer.recordFailure(
      request(),
      new Error('cache down'),
      '3',
      'admin-web',
      '/auth/keys',
      false,
    )
    expect(recordSignRequest).toHaveBeenLastCalledWith({
      version: '3',
      clientType: 'admin-web',
      result: 'rejected',
      reason: 'unknown',
    })
  })
})
