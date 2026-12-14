import { describe, expect, it } from 'vitest'

import { isLocaleMessages, resolveMessage } from '../i18n-messages'

describe('resolveMessage（当前语言 → zh_CN → 调用方 fallback → key）', () => {
  const zh = { 'app.base.signin': '登 录', 'app.base.password': '密码' }
  const en = { 'app.base.signin': 'Sign In', 'app.base.password': '' }

  it('当前语言命中时优先返回当前译文', () => {
    expect(resolveMessage(en, zh, 'app.base.signin', '登录')).toBe('Sign In')
  })

  it('当前语言缺失 / 空串时回退 zh_CN', () => {
    expect(resolveMessage(en, zh, 'app.base.password', '密码')).toBe('密码')
    expect(resolveMessage({}, zh, 'app.base.signin')).toBe('登 录')
  })

  it('语言包都缺失时使用调用方 fallback 文案', () => {
    expect(resolveMessage({}, {}, 'not.exists', '兜底文案')).toBe('兜底文案')
  })

  it('全部缺失时返回 key 本身（便于在页面上发现漏翻）', () => {
    expect(resolveMessage(null, undefined, 'not.exists')).toBe('not.exists')
  })

  it('null 译文按缺失处理', () => {
    expect(resolveMessage({ k: null }, { k: '中文' }, 'k')).toBe('中文')
  })
})

describe('isLocaleMessages（缓存形状判定）', () => {
  it('接受字符串 / null 值的对象', () => {
    expect(isLocaleMessages({ a: 'x', b: null })).toBe(true)
    expect(isLocaleMessages({})).toBe(true)
  })

  it('拒绝数组 / 数字值 / null / 字符串', () => {
    expect(isLocaleMessages([])).toBe(false)
    expect(isLocaleMessages({ a: 1 })).toBe(false)
    expect(isLocaleMessages(null)).toBe(false)
    expect(isLocaleMessages('{"a":"x"}')).toBe(false)
  })
})
