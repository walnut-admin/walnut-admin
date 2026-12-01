import type { ClassConstructor } from 'class-transformer'
import { Locale } from '@walnut/contract'
import { plainToInstance } from 'class-transformer'
import { validateSync } from 'class-validator'
import { describe, expect, it } from 'vitest'
import { SysLangDTOCreateRequest, SysLangDTOUpdateRequest } from '../lang.dto'

/** ④（2026-11 F2）：真 PATCH 语义（口径同 F1 的 menu.dto.spec，说明见 dictType 的同名 spec） */
function parse(dto: ClassConstructor<object>, body: Record<string, unknown>) {
  return plainToInstance(dto, body, { exposeUnsetFields: false }) as Record<string, unknown>
}

describe('update DTO / lang：真 partial（preserveAbsent）', () => {
  it('只给 description ⇒ lang/order/status 不落键，校验放行', () => {
    const instance = parse(SysLangDTOUpdateRequest, { description: 'only-desc' })

    expect(Object.keys(instance)).toEqual(['description'])
    expect(instance.lang).toBeUndefined()
    expect(instance.order).toBeUndefined()
    expect(instance.status).toBeUndefined()
    expect(validateSync(instance)).toEqual([])
  })

  it('显式 null（有意的清空）必须保留', () => {
    const instance = parse(SysLangDTOUpdateRequest, { description: null, order: 3 })

    expect(Object.hasOwn(instance, 'description')).toBe(true)
    expect(instance.description).toBeNull()
    expect(instance.order).toBe(3)
    expect(instance.lang).toBeUndefined()
  })
})

/**
 * C10-2 / D9：lang 是封闭值集（contract Locale 唯一真源）。
 * 这里钉 DTO 层：非法值在进入 repository 之前就被 IsIn 拒绝（HTTP 面 = 40099）。
 */
describe('lang 值集 / lang：contract Locale 封闭（onlyIn）', () => {
  const legalLangs = Object.values(Locale)

  function isInErrorOf(instance: object) {
    return validateSync(instance).some(
      (error) => error.property === 'lang' && error.constraints?.isIn !== undefined,
    )
  }

  it('create：contract 的每个合法值都放行', () => {
    for (const lang of legalLangs) {
      const instance = parse(SysLangDTOCreateRequest, {
        lang,
        description: `legal ${lang}`,
        order: 1,
        status: true,
      })
      expect(validateSync(instance), lang).toEqual([])
    }
  })

  it('create：值集外（ja_JP / zh-CN / 空串）→ isIn 拒绝', () => {
    for (const lang of ['ja_JP', 'zh-CN', 'en-US', '']) {
      const instance = parse(SysLangDTOCreateRequest, {
        lang,
        description: 'illegal',
        order: 1,
        status: true,
      })
      expect(isInErrorOf(instance), lang).toBe(true)
    }
  })

  it('update：值集外 → isIn 拒绝；合法值 → 放行', () => {
    const illegal = parse(SysLangDTOUpdateRequest, { lang: 'ja_JP' })
    expect(isInErrorOf(illegal)).toBe(true)

    const legal = parse(SysLangDTOUpdateRequest, { lang: 'zh_CN' })
    expect(validateSync(legal)).toEqual([])
  })
})
