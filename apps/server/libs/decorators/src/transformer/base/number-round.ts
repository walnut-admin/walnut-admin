/**
 * mathjs `round(number, n)` 的本地等价实现（默认 config：relTol=1e-12 / absTol=1e-15）。
 *
 * 为什么本地化：`@walnut-server/decorators` 被几乎整个 server 依赖，`import { round } from 'mathjs'`
 * 会把 mathjs 根入口（1138 个导出）拉进每个 Vitest worker 与生产进程；这里只用一个纯数值函数。
 * 实现按 mathjs@15.3.0（Apache-2.0）的 round number 分支 / roundNumber / toFixed / roundDigits /
 * splitNumber / nearlyEqual 移植（含精度 0..15 校验与抛错文案）；数值校验/转换仍由 DTO validator 负责。
 * LINK: https://github.com/josdejong/mathjs/blob/develop/src/function/arithmetic/round.ts
 * LINK: https://github.com/josdejong/mathjs/blob/develop/src/utils/number.ts
 */

const MATHJS_REL_TOL = 1e-12
const MATHJS_ABS_TOL = 1e-15
const MATHJS_EPSILON_EXPONENT = 12
const ROUND_DECIMALS_MESSAGE =
  'Number of decimals in function round must be an integer from 0 to 15 inclusive'

interface ISplitNumber {
  sign: string
  coefficients: number[]
  exponent: number
}

function isInteger(value: number): boolean {
  return Number.isFinite(value) ? value === Math.round(value) : false
}

function zeros(length: number): number[] {
  const arr: number[] = []
  for (let index = 0; index < length; index++) arr.push(0)
  return arr
}

/** 把十进制字面量拆成 sign / 去尾零的有效数字数组 / 十进制指数（mathjs splitNumber） */
function splitNumber(value: number): ISplitNumber {
  const match = String(value)
    .toLowerCase()
    .match(/^(-?)(\d+(?:\.\d*)?)(e([+-]?\d+))?$/)
  if (!match) throw new SyntaxError(`Invalid number ${value}`)

  const sign = match[1]!
  const digits = match[2]!
  let exponent = Number.parseFloat(match[4] ?? '0')
  const dot = digits.indexOf('.')
  exponent += dot !== -1 ? dot - 1 : digits.length - 1

  const coefficients = digits
    .replace('.', '')
    .replace(/^0*/, (leadingZeros) => {
      exponent -= leadingZeros.length
      return ''
    })
    .replace(/0*$/, '')
    .split('')
    .map((digit) => parseInt(digit, 10))

  if (coefficients.length === 0) {
    coefficients.push(0)
    exponent++
  }

  return { sign, coefficients, exponent }
}

/** 对有效数字做十进制四舍五入（mathjs roundDigits：digit >= 5 进位） */
function roundDigits(split: ISplitNumber, precision: number): ISplitNumber {
  const rounded: ISplitNumber = {
    sign: split.sign,
    coefficients: split.coefficients,
    exponent: split.exponent,
  }
  const coefficients = rounded.coefficients

  while (precision <= 0) {
    coefficients.unshift(0)
    rounded.exponent++
    precision++
  }

  if (coefficients.length > precision) {
    const removed = coefficients.splice(precision, coefficients.length - precision)
    if (removed[0]! >= 5) {
      let index = precision - 1
      coefficients[index]!++
      while (coefficients[index] === 10) {
        coefficients.pop()
        if (index === 0) {
          coefficients.unshift(0)
          rounded.exponent++
          index++
        }
        index--
        coefficients[index]!++
      }
    }
  }

  return rounded
}

/** 定点小数字符串（mathjs toFixed，非 JS 的 Number#toFixed） */
function toFixed(value: number, precision: number): string {
  if (Number.isNaN(value) || !Number.isFinite(value)) return String(value)

  const splitValue = splitNumber(value)
  const rounded = roundDigits(splitValue, splitValue.exponent + 1 + precision)
  let coefficients = rounded.coefficients
  let p = rounded.exponent + 1

  const pp = p + (precision || 0)
  if (coefficients.length < pp) coefficients = coefficients.concat(zeros(pp - coefficients.length))

  if (p < 0) {
    coefficients = zeros(-p + 1).concat(coefficients)
    p = 1
  }

  if (p < coefficients.length) {
    const integerPart = p === 0 ? '0.' : `${coefficients.slice(0, p).join('')}.`
    return rounded.sign + integerPart + coefficients.slice(p).join('')
  }

  return rounded.sign + coefficients.join('')
}

function roundNumberToDecimals(value: number, decimals: number = 0): number {
  if (!isInteger(decimals) || decimals < 0 || decimals > 15) {
    throw new Error(ROUND_DECIMALS_MESSAGE)
  }
  return Number.parseFloat(toFixed(value, decimals))
}

function nearlyEqual(a: number, b: number, relTol: number, absTol: number): boolean {
  if (Number.isNaN(a) || Number.isNaN(b)) return false
  if (!Number.isFinite(a) || !Number.isFinite(b)) return a === b
  if (a === b) return true
  return Math.abs(a - b) <= Math.max(relTol * Math.max(Math.abs(a), Math.abs(b)), absTol)
}

/**
 * mathjs `round(x, n)` 的 number,number 分支：
 * 先把 x 在 relTol 精度上消掉浮点噪声，再做十进制四舍五入。
 */
function roundNumberValue(value: number, decimals: number): number {
  if (decimals >= MATHJS_EPSILON_EXPONENT) return roundNumberToDecimals(value, decimals)

  const valueAtEpsilon = roundNumberToDecimals(value, MATHJS_EPSILON_EXPONENT)
  const selected = nearlyEqual(value, valueAtEpsilon, MATHJS_REL_TOL, MATHJS_ABS_TOL)
    ? valueAtEpsilon
    : value
  return roundNumberToDecimals(selected, decimals)
}

/**
 * mathjs `round(x, n)` 的等价入口（number 输入 + 与 mathjs typed-function 相同的
 * string / boolean / bigint / array 隐式转换；装饰器契约实际只会传 number）。
 */
export function roundNumber(value: number, decimals?: number): number
export function roundNumber(value: unknown, decimals?: number): unknown
export function roundNumber(value: unknown, decimals: number = 0): unknown {
  if (typeof value === 'number') return roundNumberValue(value, decimals)

  if (typeof value === 'bigint') return value

  if (typeof value === 'string') {
    const converted = Number(value)
    // eslint-disable-next-line unicorn/prefer-type-error -- 与 mathjs typed-function 的 string→number 转换抛错类型（Error）保持一致
    if (Number.isNaN(converted)) throw new Error(`Cannot convert "${value}" to a number`)
    return roundNumberValue(converted, decimals)
  }

  if (typeof value === 'boolean') return roundNumberValue(+value, decimals)

  if (Array.isArray(value)) return value.map((item) => roundNumber(item, decimals))

  throw new TypeError(
    `Unexpected type of argument in function round (expected: number, actual: ${typeof value})`,
  )
}
