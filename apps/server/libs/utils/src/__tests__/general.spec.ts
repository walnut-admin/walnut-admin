import { objectToPaths } from '@walnut/utils/object-paths'
import { describe, expect, it, vi } from 'vitest'

import { objectToPaths as objectToPathsFromGeneral, omitUndefined, retryAsync } from '../general'

/**
 * 上收回归：`@walnut-server/utils/general` 的旧导入面必须仍指向同一实现，
 * 默认行为与迁移前一致（服务端旧实现无 ignoreKeys）。
 */
describe('objectToPaths re-export（general.ts）', () => {
  it('与 @walnut/utils/object-paths 是同一函数', () => {
    expect(objectToPathsFromGeneral).toBe(objectToPaths)
  })

  it('嵌套对象 / 数组 / null 的扁平结果与迁移前一致', () => {
    expect(
      objectToPathsFromGeneral({
        a: { b: 1, c: [2, { d: 'x' }] },
        e: null,
        f: false,
        g: {},
        h: [],
      }),
    ).toEqual({
      'a.b': 1,
      'a.c[0]': 2,
      'a.c[1].d': 'x',
      e: null,
      f: false,
    })
  })
})

describe('retryAsync（幂等缓存失效 / 版本 INCR 的重试）', () => {
  it('前两次失败、第三次成功：返回结果且 onError 记录两次', async () => {
    const onError = vi.fn()
    const action = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('first'))
      .mockRejectedValueOnce(new Error('second'))
      .mockResolvedValueOnce('ok')

    await expect(retryAsync(action, { delayMs: 0, onError })).resolves.toBe('ok')
    expect(action).toHaveBeenCalledTimes(3)
    expect(onError).toHaveBeenCalledTimes(2)
  })

  it('重试耗尽：抛出最后一次错误（调用方必须记录/降级，不得静默吞掉）', async () => {
    const onError = vi.fn()
    const action = vi.fn(async () => {
      throw new Error('redis down')
    })

    await expect(retryAsync(action, { attempts: 2, delayMs: 0, onError })).rejects.toThrow(
      'redis down',
    )
    expect(action).toHaveBeenCalledTimes(2)
    expect(onError).toHaveBeenCalledTimes(2)
  })

  it('默认 attempts=3：持续失败时最多尝试三次', async () => {
    const action = vi.fn(async () => {
      throw new Error('boom')
    })

    await expect(retryAsync(action, { delayMs: 0 })).rejects.toThrow('boom')
    expect(action).toHaveBeenCalledTimes(3)
  })
})

describe('omitUndefined（真 PATCH 的 service 侧收尾）', () => {
  it('只删 undefined：显式 null / false / 空串 / 空数组都保留', () => {
    expect(
      omitUndefined({
        a: undefined,
        b: null,
        c: false,
        d: '',
        e: [],
        f: 0,
      }),
    ).toEqual({ b: null, c: false, d: '', e: [], f: 0 })
  })

  it('不改入参（返回新对象）', () => {
    const source = { a: undefined, b: 1 }
    const result = omitUndefined(source)
    expect(result).not.toBe(source)
    expect(Object.hasOwn(source, 'a')).toBe(true)
  })
})
