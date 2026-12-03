import { describe, expect, it } from 'vitest'
import {
  coerceScalar,
  createSeparatorCodec,
  decodeTypedValue,
  encodeTypedValue,
} from './valueCodec'

describe('coerceScalar', () => {
  it('string：任意标量转字符串', () => {
    expect(coerceScalar(1, 'string')).toBe('1')
    expect(coerceScalar(true, 'string')).toBe('true')
    expect(coerceScalar('', 'string')).toBe('')
  })

  it('number：按 Number() 转换', () => {
    expect(coerceScalar('1', 'number')).toBe(1)
    expect(coerceScalar(1, 'number')).toBe(1)
    expect(coerceScalar('1.5', 'number')).toBe(1.5)
  })

  it('boolean：字典 wire 协议（字符串 true/false）与 JS 布尔互转，其余原样', () => {
    expect(coerceScalar('true', 'boolean')).toBe(true)
    expect(coerceScalar('false', 'boolean')).toBe(false)
    expect(coerceScalar(true, 'boolean')).toBe(true)
    expect(coerceScalar(false, 'boolean')).toBe(false)
    expect(coerceScalar(1, 'boolean')).toBe(1)
  })
})

describe('decodeTypedValue（表单模型 → 控件值）', () => {
  it('空值（null / undefined / 空串 / NaN）统一归一为 null', () => {
    for (const empty of [null, undefined, '', Number.NaN]) {
      expect(decodeTypedValue(empty, { valueType: 'string' })).toBeNull()
      expect(decodeTypedValue(empty, { valueType: 'number' })).toBeNull()
      expect(decodeTypedValue(empty, { valueType: 'boolean' })).toBeNull()
    }
  })

  it('0 / false 不是空值', () => {
    expect(decodeTypedValue(0, { valueType: 'number' })).toBe(0)
    expect(decodeTypedValue(false, { valueType: 'boolean' })).toBe(false)
    expect(decodeTypedValue(false, { valueType: 'string' })).toBe('false')
  })

  it('string 标量：数字 / 布尔都转成字符串（旧 WithValue 行为）', () => {
    expect(decodeTypedValue(1)).toBe('1')
    expect(decodeTypedValue('1')).toBe('1')
    expect(decodeTypedValue(true)).toBe('true')
    expect(decodeTypedValue(false)).toBe('false')
  })

  it('number 标量', () => {
    expect(decodeTypedValue('1', { valueType: 'number' })).toBe(1)
    expect(decodeTypedValue(1, { valueType: 'number' })).toBe(1)
  })

  it('boolean 标量', () => {
    expect(decodeTypedValue('true', { valueType: 'boolean' })).toBe(true)
    expect(decodeTypedValue('false', { valueType: 'boolean' })).toBe(false)
    expect(decodeTypedValue(true, { valueType: 'boolean' })).toBe(true)
    expect(decodeTypedValue(false, { valueType: 'boolean' })).toBe(false)
    expect(decodeTypedValue(1, { valueType: 'boolean' })).toBe(1)
  })

  it('数组：逐项 coerce（multiple 无分隔符的常态）', () => {
    expect(decodeTypedValue(['1', '2'], { valueType: 'string', multiple: true })).toEqual([
      '1',
      '2',
    ])
    expect(decodeTypedValue(['1', '2'], { valueType: 'number', multiple: true })).toEqual([1, 2])
    expect(decodeTypedValue(['true', 'false'], { valueType: 'boolean', multiple: true })).toEqual([
      true,
      false,
    ])
    expect(decodeTypedValue([1, 0], { valueType: 'boolean', multiple: true })).toEqual([1, 0])
  })

  it('multiple + valueSeparator：字符串按分隔符 split 后逐项 coerce', () => {
    expect(decodeTypedValue('a,b', { multiple: true, valueSeparator: ',' })).toEqual(['a', 'b'])
    expect(
      decodeTypedValue('1,2', { valueType: 'number', multiple: true, valueSeparator: ',' }),
    ).toEqual([1, 2])
    expect(
      decodeTypedValue('true,false', { valueType: 'boolean', multiple: true, valueSeparator: ',' }),
    ).toEqual([true, false])
  })

  it('multiple + valueSeparator 但 value 已是数组：逐项 coerce 而不是对数组 split（旧 HOC 会崩）', () => {
    expect(decodeTypedValue(['1', '2'], { multiple: true, valueSeparator: ',' })).toEqual([
      '1',
      '2',
    ])
  })

  it('multiple 但无 valueSeparator 的标量：直接 coerce，不再对非数组调 map（旧 HOC 会崩）', () => {
    expect(decodeTypedValue('1', { valueType: 'number', multiple: true })).toBe(1)
    expect(decodeTypedValue('true', { valueType: 'boolean', multiple: true })).toBe(true)
  })

  it('非 multiple 但带 valueSeparator：按标量处理，不 split', () => {
    expect(decodeTypedValue('a,b', { valueSeparator: ',' })).toBe('a,b')
    expect(
      Number.isNaN(decodeTypedValue('1,2', { valueType: 'number', valueSeparator: ',' })),
    ).toBe(true)
  })
})

describe('encodeTypedValue（控件值 → 表单模型）', () => {
  it('空值（null / undefined / 空串 / NaN）统一归一为 null', () => {
    for (const empty of [null, undefined, '', Number.NaN]) {
      expect(encodeTypedValue(empty)).toBeNull()
      expect(encodeTypedValue(empty, { valueType: 'boolean' })).toBeNull()
    }
  })

  it('0 / false 不是空值', () => {
    expect(encodeTypedValue(0, { valueType: 'number' })).toBe(0)
    expect(encodeTypedValue(false, { valueType: 'boolean' })).toBe(false)
  })

  it('string 标量：保持控件回传的原值（数值选项的模型不被 String 化）', () => {
    expect(encodeTypedValue('a')).toBe('a')
    expect(encodeTypedValue(1)).toBe(1)
  })

  it('number 标量：保持控件回传的原值（选项值就是模型类型）', () => {
    expect(encodeTypedValue(1, { valueType: 'number' })).toBe(1)
  })

  it('boolean 标量：字典 wire 协议映射', () => {
    expect(encodeTypedValue('true', { valueType: 'boolean' })).toBe(true)
    expect(encodeTypedValue('false', { valueType: 'boolean' })).toBe(false)
    expect(encodeTypedValue(true, { valueType: 'boolean' })).toBe(true)
    expect(encodeTypedValue(false, { valueType: 'boolean' })).toBe(false)
  })

  it('数组：逐项 coerce', () => {
    expect(encodeTypedValue(['1', '2'])).toEqual(['1', '2'])
    expect(encodeTypedValue([1, 2])).toEqual(['1', '2'])
    expect(encodeTypedValue(['1', '2'], { valueType: 'number' })).toEqual([1, 2])
  })

  it('boolean 数组：逐项映射 wire 值（旧 HOC 原样返回数组的 bug）', () => {
    expect(encodeTypedValue(['true', 'false'], { valueType: 'boolean', multiple: true })).toEqual([
      true,
      false,
    ])
    expect(encodeTypedValue([true, false], { valueType: 'boolean', multiple: true })).toEqual([
      true,
      false,
    ])
  })

  it('数组 + valueSeparator：coerce 后 join', () => {
    expect(encodeTypedValue(['1', '2'], { valueSeparator: ',' })).toBe('1,2')
    expect(encodeTypedValue([1, 2], { valueType: 'number', valueSeparator: ',' })).toBe('1,2')
    expect(
      encodeTypedValue(['true', 'false'], {
        valueType: 'boolean',
        multiple: true,
        valueSeparator: ',',
      }),
    ).toBe('true,false')
  })

  it('valueSeparator + 单选标量：原样返回，不对标量 join（旧 HOC 会抛 TypeError）', () => {
    expect(() => encodeTypedValue('a', { valueSeparator: ',' })).not.toThrow()
    expect(encodeTypedValue('a', { valueSeparator: ',' })).toBe('a')
    expect(encodeTypedValue(1, { valueType: 'number', valueSeparator: ',' })).toBe(1)
  })

  it('boolean multiple 无 valueSeparator：返回布尔数组（字典 checkbox 的回写路径）', () => {
    expect(encodeTypedValue(['true', 'false'], { valueType: 'boolean', multiple: true })).toEqual([
      true,
      false,
    ])
  })
})

describe('decode / encode 往返（字典布尔值协议）', () => {
  it('boolean 单选：wire 字符串 / JS 布尔 → 控件布尔 → 表单模型布尔', () => {
    expect(decodeTypedValue('true', { valueType: 'boolean' })).toBe(true)
    expect(encodeTypedValue(true, { valueType: 'boolean' })).toBe(true)

    expect(decodeTypedValue('false', { valueType: 'boolean' })).toBe(false)
    expect(encodeTypedValue(false, { valueType: 'boolean' })).toBe(false)

    // 旧字典值（字符串）也走同一路径：控件回传布尔，模型保持布尔
    expect(encodeTypedValue('true', { valueType: 'boolean' })).toBe(true)
    expect(encodeTypedValue('false', { valueType: 'boolean' })).toBe(false)
  })

  it('boolean 多选 + 分隔符：wire 字符串 ⇄ JS 布尔数组', () => {
    const decoded = decodeTypedValue('true,false', {
      valueType: 'boolean',
      multiple: true,
      valueSeparator: ',',
    })
    expect(decoded).toEqual([true, false])
    expect(
      encodeTypedValue(decoded, { valueType: 'boolean', multiple: true, valueSeparator: ',' }),
    ).toBe('true,false')
  })
})

describe('createSeparatorCodec（表单模型 ⇄ 控件值，string ⇄ array）', () => {
  const codec = createSeparatorCodec('|')

  it('decode：字符串按分隔符 split 成数组', () => {
    expect(codec.decode('1|2')).toEqual(['1', '2'])
    expect(createSeparatorCodec(',').decode('a,b,c')).toEqual(['a', 'b', 'c'])
  })

  it('decode：单元素 / 空值', () => {
    expect(codec.decode('1')).toEqual(['1'])
    for (const empty of [null, undefined, '', Number.NaN]) {
      expect(codec.decode(empty)).toBeNull()
    }
  })

  it('decode：已是数组原样返回；非字符串模型原样返回（不做类型强转）', () => {
    const array = ['1', '2']
    expect(codec.decode(array)).toBe(array)
    expect(codec.decode(1)).toBe(1)
    expect(codec.decode(true)).toBe(true)
  })

  it('encode：数组 join；单元素 / 空数组', () => {
    expect(codec.encode(['1', '2'])).toBe('1|2')
    expect(codec.encode(['1'])).toBe('1')
    expect(codec.encode([1, 2])).toBe('1|2')
    expect(codec.encode([])).toBe('')
  })

  it('encode：空值归一 null；非数组原样返回', () => {
    for (const empty of [null, undefined, '', Number.NaN]) {
      expect(codec.encode(empty)).toBeNull()
    }
    expect(codec.encode('1|2')).toBe('1|2')
    expect(codec.encode(1)).toBe(1)
  })

  it('往返幂等：wire 字符串 → 控件数组 → wire 字符串', () => {
    for (const wire of ['1|2', '1', 'a|b|c']) {
      expect(codec.encode(codec.decode(wire))).toBe(wire)
    }
  })

  it('与 valueType 分层叠加：codec 管序列化形态，组件管类型语义', () => {
    const wire = '1|2'
    const control = decodeTypedValue(codec.decode(wire), { valueType: 'number', multiple: true })
    expect(control).toEqual([1, 2])

    const back = codec.encode(encodeTypedValue(control, { valueType: 'number', multiple: true }))
    expect(back).toBe('1|2')
  })
})
