import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isCrudSubmittableAction, resolveCrudDefaultButton } from '../utils'

describe('crud detail 只读兜底', () => {
  it('只有 create / update 可提交；detail 永不触发接口', () => {
    expect(isCrudSubmittableAction('create')).toBe(true)
    expect(isCrudSubmittableAction('update')).toBe(true)
    expect(isCrudSubmittableAction('detail')).toBe(false)
  })

  it('detail 强制关闭默认 Yes/No，即使视图忘了传 defaultButton:false', () => {
    expect(resolveCrudDefaultButton('detail', undefined)).toBe(false)
    expect(resolveCrudDefaultButton('detail', true)).toBe(false)
  })

  it('create / update 保留调用方配置（undefined 沿用默认 true）', () => {
    expect(resolveCrudDefaultButton('create', undefined)).toBeUndefined()
    expect(resolveCrudDefaultButton('update', undefined)).toBeUndefined()
    expect(resolveCrudDefaultButton('update', false)).toBe(false)
    expect(resolveCrudDefaultButton('create', true)).toBe(true)
  })
})

describe('crud / dialog detail 只读兜底的接线', () => {
  const crudSource = readFileSync(resolve(import.meta.dirname, '../index.vue'), 'utf8')
  const dialogSource = readFileSync(
    resolve(import.meta.dirname, '../../../UI/Form/src/components/Extend/Dialog/index.vue'),
    'utf8',
  )

  it('crud 对 detail 强制 defaultButton=false，并在 onYes 入口拒绝非 create/update', () => {
    expect(crudSource).toContain('defaultButton: resolveCrudDefaultButton(')
    expect(crudSource).toContain('if (!isCrudSubmittableAction(actionType.value)) {')
    // onYes 只在 detail 保护之后才调用 baseAPI[actionType]
    const guardIndex = crudSource.indexOf('if (!isCrudSubmittableAction(actionType.value))')
    const apiIndex = crudSource.indexOf('getBaseApi.value[actionType.value]')
    expect(guardIndex).toBeGreaterThan(0)
    expect(apiIndex).toBeGreaterThan(guardIndex)
  })

  it('form Dialog 的 onYes 在 detail 模式下直接返回（不校验不提交）', () => {
    const guardIndex = dialogSource.indexOf("actionType) === 'detail') return")
    const validateIndex = dialogSource.indexOf('formRef.value!.validate()')
    expect(guardIndex).toBeGreaterThan(0)
    expect(validateIndex).toBeGreaterThan(guardIndex)
  })
})
