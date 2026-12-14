import { describe, expect, it } from 'vitest'
import { classifyScanCodeFailure } from './scanner'

describe('classifyScanCodeFailure', () => {
  it('用户取消 → cancelled（页面静默回 idle）', () => {
    expect(classifyScanCodeFailure('scanCode:fail cancel')).toEqual({ status: 'cancelled' })
    expect(classifyScanCodeFailure('SCANCODE:FAIL CANCEL')).toEqual({ status: 'cancelled' })
  })

  it('权限拒绝 → permission-denied + 可读提示', () => {
    for (const message of [
      'scanCode:fail auth deny',
      'scanCode:fail authorize no response',
      'scanCode:fail permission denied',
    ]) {
      const result = classifyScanCodeFailure(message)
      expect(result.status).toBe('permission-denied')
      if (result.status !== 'permission-denied') throw new Error('unexpected status')
      expect(result.message).toContain('相机权限')
    }
  })

  it('其它失败 → unavailable，保留 errMsg 便于排查', () => {
    const result = classifyScanCodeFailure('scanCode:fail some native error')
    expect(result.status).toBe('unavailable')
    if (result.status !== 'unavailable') throw new Error('unexpected status')
    expect(result.message).toContain('some native error')
  })

  it('空 errMsg 也有兜底提示', () => {
    const result = classifyScanCodeFailure('')
    expect(result.status).toBe('unavailable')
    if (result.status !== 'unavailable') throw new Error('unexpected status')
    expect(result.message).not.toBe('')
  })
})
