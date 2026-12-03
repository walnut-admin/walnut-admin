import { describe, expect, it } from 'vitest'
import { defaultPhrasesLoader } from './phrases'

describe('defaultPhrasesLoader', () => {
  it('zh_CN 返回包内内置词条', async () => {
    const phrases = await defaultPhrasesLoader('zh_CN')

    expect(phrases).toMatchObject({ Find: '查找' })
  })

  it('非 zh_CN 返回 undefined（组件回退英文默认文案）', async () => {
    await expect(defaultPhrasesLoader('en_US')).resolves.toBeUndefined()
  })
})
