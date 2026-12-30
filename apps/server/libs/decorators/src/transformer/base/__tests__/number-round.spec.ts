import { instanceToPlain } from 'class-transformer'
import { describe, expect, it } from 'vitest'

import { WalnutAdminDecoratorFieldNumber } from '../../../field/number.decorator'
import { roundNumber } from '../number-round'
import { WalnutAdminDecoratorTransformNumberRound } from '../number.transformer'

const ROUND_DECIMALS_MESSAGE =
  'Number of decimals in function round must be an integer from 0 to 15 inclusive'

/**
 * 锁定 `roundNumber` 与 mathjs `round(number, n)` 的数值语义（mathjs@15.3.0 默认
 * config）。这些边界值是差分探针里从 mathjs 实测得到的回归样本。
 */
describe('roundNumber（mathjs round 的本地等价实现）', () => {
  it('按十进制四舍五入：digit >= 5 进位，负数远离零', () => {
    expect(roundNumber(1.005, 2)).toBe(1.01)
    expect(roundNumber(2.675, 2)).toBe(2.68)
    expect(roundNumber(-1.005, 2)).toBe(-1.01)
    expect(roundNumber(0.125, 2)).toBe(0.13)
    expect(roundNumber(-0.125, 2)).toBe(-0.13)
    expect(roundNumber(1.5, 0)).toBe(2)
    expect(roundNumber(-1.5, 0)).toBe(-2)
    expect(roundNumber(2.5, 0)).toBe(3)
    expect(roundNumber(-2.5, 0)).toBe(-3)
    expect(roundNumber(123.45678, 2)).toBe(123.46)
    expect(roundNumber(1.2345678901234567, 15)).toBe(1.234567890123457)
  })

  it('先用 relTol=1e-12 / absTol=1e-15 消掉浮点噪声，再按精度取整', () => {
    expect(roundNumber(2.6749999999999998, 2)).toBe(2.68)
    expect(roundNumber(1.0000000000000002, 0)).toBe(1)
    expect(roundNumber(1.000000000001, 12)).toBe(1.000000000001)
    expect(roundNumber(1.000000000001, 10)).toBe(1)
    expect(roundNumber(0.1 + 0.2, 1)).toBe(0.3)
  })

  it('特殊数值：NaN / ±Infinity / 0 / 极小值 / 极大值', () => {
    expect(roundNumber(NaN, 2)).toBeNaN()
    expect(roundNumber(Infinity, 2)).toBe(Infinity)
    expect(roundNumber(-Infinity, 2)).toBe(-Infinity)
    expect(roundNumber(0, 2)).toBe(0)
    expect(Object.is(roundNumber(-0, 2), 0)).toBe(true)
    expect(roundNumber(5e-324, 2)).toBe(0)
    expect(roundNumber(1e21, 2)).toBe(1e21)
  })

  it('精度只接受 0..15 的整数，抛错类型与文案与 mathjs 一致', () => {
    for (const precision of [-1, 16, 2.5, NaN, Infinity, -Infinity]) {
      expect(() => roundNumber(1.2345, precision)).toThrow(ROUND_DECIMALS_MESSAGE)
    }
  })

  it('保留 mathjs typed-function 的隐式转换（string / boolean / bigint / array）', () => {
    expect(roundNumber('3.245', 2)).toBe(3.25)
    expect(() => roundNumber('abc', 2)).toThrow('Cannot convert "abc" to a number')
    expect(roundNumber(true, 2)).toBe(1)
    expect(roundNumber(false, 2)).toBe(0)
    expect(roundNumber(123n, 16)).toBe(123n)
    expect(roundNumber([1.25, 2.5], 2)).toEqual([1.25, 2.5])
    expect(() => roundNumber(null, 2)).toThrow(TypeError)
    expect(() => roundNumber({}, 2)).toThrow(TypeError)
  })
})

describe('round 转换装饰器的序列化行为', () => {
  class RoundOnlyDTO {
    @WalnutAdminDecoratorTransformNumberRound(2)
    value: number
  }

  class RoundedArrayDTO {
    @WalnutAdminDecoratorTransformNumberRound(2, true)
    values: number[]
  }

  it('transform 直接按精度 round 原始值（toPlainOnly）', () => {
    expect(instanceToPlain(Object.assign(new RoundOnlyDTO(), { value: 1.005 }))).toEqual({
      value: 1.01,
    })
    expect(instanceToPlain(Object.assign(new RoundOnlyDTO(), { value: 2.675 }))).toEqual({
      value: 2.68,
    })
    expect(instanceToPlain(Object.assign(new RoundOnlyDTO(), { value: 0 }))).toEqual({ value: 0 })
    expect(instanceToPlain(Object.assign(new RoundOnlyDTO(), { value: null }))).toEqual({
      value: 0,
    })
  })

  it('isArray 时逐元素 round', () => {
    expect(
      instanceToPlain(Object.assign(new RoundedArrayDTO(), { values: [1.005, 2.675] })),
    ).toEqual({ values: [1.01, 2.68] })
  })

  it('字段装饰器的 precision + round 组合与 demo DTO 配置一致', () => {
    class DemoNumberDTO {
      @WalnutAdminDecoratorFieldNumber({
        transformOptions: { res: { precision: 2, round: true } },
      })
      value: number
    }

    expect(instanceToPlain(Object.assign(new DemoNumberDTO(), { value: 1.005 }))).toEqual({
      value: 1.01,
    })
    expect(instanceToPlain(Object.assign(new DemoNumberDTO(), { value: 2.675 }))).toEqual({
      value: 2.68,
    })
    expect(instanceToPlain(Object.assign(new DemoNumberDTO(), { value: 42 }))).toEqual({
      value: 42,
    })
    expect(instanceToPlain(Object.assign(new DemoNumberDTO(), { value: null }))).toEqual({
      value: 0,
    })
  })
})
