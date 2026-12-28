import { beforeEach, describe, expect, it, vi } from 'vitest'

const { factoryCtor, checkSpy } = vi.hoisted(() => ({
  factoryCtor: vi.fn(),
  checkSpy: vi.fn(),
}))

vi.mock('@zxcvbn-ts/core', () => ({
  ZxcvbnFactory: class {
    constructor() {
      factoryCtor()
    }

    checkAsync = checkSpy
  },
}))

describe('evaluatePasswordStrength', () => {
  beforeEach(() => {
    vi.resetModules()
    factoryCtor.mockReset()
    checkSpy.mockReset()
  })

  it('首次评估才加载 zxcvbn，后续复用同一实例', async () => {
    checkSpy.mockResolvedValue({ score: 2 })
    const { evaluatePasswordStrength } = await import('./strength')

    // 模块已加载（Password 组件挂载）但尚未输入密码：不得提前实例化 zxcvbn。
    expect(factoryCtor).not.toHaveBeenCalled()

    await expect(evaluatePasswordStrength('abcdefgh')).resolves.toEqual({ score: 2 })
    expect(factoryCtor).toHaveBeenCalledTimes(1)
    expect(checkSpy).toHaveBeenCalledWith('abcdefgh')

    await expect(evaluatePasswordStrength('another-password')).resolves.toEqual({ score: 2 })
    expect(factoryCtor).toHaveBeenCalledTimes(1)
    expect(checkSpy).toHaveBeenCalledTimes(2)
  })

  it('加载失败不缓存拒绝结果，下一次评估会重试', async () => {
    factoryCtor.mockImplementationOnce(() => {
      throw new Error('zxcvbn unavailable')
    })
    checkSpy.mockResolvedValue({ score: 1 })
    const { evaluatePasswordStrength } = await import('./strength')

    await expect(evaluatePasswordStrength('first')).rejects.toThrow('zxcvbn unavailable')
    await expect(evaluatePasswordStrength('second')).resolves.toEqual({ score: 1 })
    expect(factoryCtor).toHaveBeenCalledTimes(2)
    expect(checkSpy).toHaveBeenCalledWith('second')
  })

  it('并发评估共用同一次加载与同一实例', async () => {
    checkSpy.mockResolvedValue({ score: 3 })
    const { evaluatePasswordStrength } = await import('./strength')

    const results = await Promise.all([
      evaluatePasswordStrength('first-password'),
      evaluatePasswordStrength('second-password'),
    ])

    expect(results).toEqual([{ score: 3 }, { score: 3 }])
    expect(factoryCtor).toHaveBeenCalledTimes(1)
    expect(checkSpy).toHaveBeenCalledTimes(2)
  })
})
