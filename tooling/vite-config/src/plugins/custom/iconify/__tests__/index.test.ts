import type { Plugin } from 'vite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  iconBundleCodeMap,
  iconListCodeMap,
  RESOLVED_VIRTUAL_MODULE_ICON_BUNDLE,
  RESOLVED_VIRTUAL_MODULE_ICON_LIST,
  RESOLVED_VIRTUAL_MODULE_ICON_SET,
  VIRTUAL_MODULE_ICON_BUNDLE,
  VIRTUAL_MODULE_ICON_LIST,
  VIRTUAL_MODULE_ICON_SET,
} from '../const.ts'
import { IconifyPlugin } from '../index.ts'

interface HookShape {
  filter?: { id?: unknown }
  handler?: (...args: never[]) => unknown
}

/** 钩子必须是带 id filter 的对象形式；filter 具体是不是 RegExp 由用例断言。 */
function getFilteredHook(plugin: Plugin, name: 'resolveId' | 'load') {
  const hook = plugin[name] as unknown as HookShape
  expect(hook, `${name} 应为对象形式的钩子`).toBeTypeOf('object')
  expect(hook.filter?.id, `${name} 缺少 id filter`).toBeInstanceOf(RegExp)
  expect(hook.handler, `${name} 缺少 handler`).toBeTypeOf('function')
  return {
    filter: hook.filter?.id as RegExp,
    handler: hook.handler as (...args: never[]) => unknown,
  }
}

const VIRTUAL_MODULE_PAIRS = [
  [VIRTUAL_MODULE_ICON_BUNDLE, RESOLVED_VIRTUAL_MODULE_ICON_BUNDLE],
  [VIRTUAL_MODULE_ICON_LIST, RESOLVED_VIRTUAL_MODULE_ICON_LIST],
  [VIRTUAL_MODULE_ICON_SET, RESOLVED_VIRTUAL_MODULE_ICON_SET],
] as const

/** 非目标 ID：query 变体、未知虚拟模块与框架子模块 —— filter 与 handler 都必须忽略它们。 */
const NON_TARGET_IDS = [
  'virtual:icon/unknown',
  'virtual:icon/list?raw',
  'virtual:icon/set?used',
  'virtual:icon/bundle?import',
  'virtual:icon/list/extra',
  '\0virtual:icon/list?used',
  '\0virtual:icon/unknown',
  '\0virtual:icon/list/extra',
  '/workspace/apps/admin/src/App.vue',
  '/workspace/apps/admin/src/App.vue?vue&type=script&setup=true&lang.ts',
  '/workspace/apps/admin/src/App.vue?vue&type=style&index=0&lang.css',
  '/workspace/apps/admin/node_modules/vue/dist/vue.runtime.esm-bundler.js',
] as const

describe('vite-plugin-icon-bundle 的 hook filter', () => {
  afterEach(() => {
    iconBundleCodeMap.delete('default')
    iconListCodeMap.delete('default')
  })

  it('resolveId：只放行三个裸虚拟 ID，handler 对 query / 子模块仍返回 undefined', () => {
    const hook = getFilteredHook(IconifyPlugin(), 'resolveId')
    const resolveId = hook.handler as unknown as (id: string) => string | undefined

    for (const [raw, resolved] of VIRTUAL_MODULE_PAIRS) {
      expect(hook.filter.test(raw)).toBe(true)
      expect(resolveId(raw)).toBe(resolved)
      // 已解析的 ID 不是 resolveId 的输入，filter 不应放行
      expect(hook.filter.test(resolved)).toBe(false)
      expect(resolveId(resolved)).toBeUndefined()
    }

    for (const id of NON_TARGET_IDS) {
      expect(hook.filter.test(id), `filter 不应放行 ${JSON.stringify(id)}`).toBe(false)
      expect(resolveId(id), `handler 应忽略 ${JSON.stringify(id)}`).toBeUndefined()
    }
  })

  it('load：只放行三个 resolved 虚拟 ID，handler 保留内容与原守卫', async () => {
    iconBundleCodeMap.set('default', 'export default "bundle"')
    iconListCodeMap.set('default', 'export default ["w-svg:a"]')

    const hook = getFilteredHook(IconifyPlugin(), 'load')
    const load = hook.handler as unknown as (id: string) => Promise<string | undefined>

    for (const [raw, resolved] of VIRTUAL_MODULE_PAIRS) {
      expect(hook.filter.test(resolved)).toBe(true)
      expect(await load(resolved)).toBeDefined()
      // load 收到的是 resolved ID，裸 ID 不应放行
      expect(hook.filter.test(raw)).toBe(false)
      expect(await load(raw)).toBeUndefined()
    }

    expect(await load(RESOLVED_VIRTUAL_MODULE_ICON_BUNDLE)).toBe('export default "bundle"')
    expect(await load(RESOLVED_VIRTUAL_MODULE_ICON_LIST)).toBe('export default ["w-svg:a"]')
    expect(await load(RESOLVED_VIRTUAL_MODULE_ICON_SET)).toContain('"w-svg"')

    for (const id of NON_TARGET_IDS) {
      expect(hook.filter.test(id), `filter 不应放行 ${JSON.stringify(id)}`).toBe(false)
      expect(await load(id), `handler 应忽略 ${JSON.stringify(id)}`).toBeUndefined()
    }
  })
})
