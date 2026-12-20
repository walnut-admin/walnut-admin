import { describe, expect, it } from 'vitest'
import { getBootstrapFailureCopy } from '../bootstrap-failure-copy'

describe('bootstrap failure copy', () => {
  it('40608 被明确解释为无头浏览器 UA 风控，而不是签名/数据库/Redis 故障', () => {
    const copy = getBootstrapFailureCopy({ step: 'sign', message: 'Not Allowed', code: 40608 })
    expect(copy.title).toContain('风控')
    expect(copy.stepLabel).toContain('sign')
    expect(copy.detail).toContain('40608')
    expect(copy.detail).toContain('Bot Detected')
    expect(copy.detail).toContain('不是签名算法失败')
    expect(copy.hint).toContain('普通 Chrome')
    expect(copy.detail).not.toContain('Not Allowed')
  })

  it('其它错误保持原「应用启动失败 + 步骤 + 原始消息」', () => {
    const copy = getBootstrapFailureCopy({ step: 'i18n', message: 'boom', code: 50000 })
    expect(copy.title).toBe('应用启动失败')
    expect(copy.stepLabel).toBe('失败的步骤：i18n')
    expect(copy.detail).toBe('boom')
  })
})
