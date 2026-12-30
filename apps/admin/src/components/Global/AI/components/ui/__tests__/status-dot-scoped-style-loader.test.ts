import { describe, expect, it } from 'vitest'
import { createApp, h } from 'vue'
import StatusDot from '../StatusDot.vue'

/**
 * 回归：unit/jsdom 下相对 import 的 `.vue` 得到的 Vite module id 是根相对 `/src/...`。
 * 测试 SFC 样式插件必须把它归一到 admin root 的真实文件（否则样式 `load()` 的 `readFile`
 * 会 ENOENT）；同时 `<style scoped>` 的 `__scopeId` 仍要挂到组件与渲染节点上。
 */
describe('statusDot scoped style loader（unit/jsdom 根相对 id 回归）', () => {
  it('相对 import 带 scoped style 的 SFC 可加载且应用 data-v 作用域', () => {
    const scopeId = (StatusDot as unknown as { __scopeId?: string }).__scopeId
    expect(scopeId).toMatch(/^data-v-[0-9a-f]+$/)

    const host = document.createElement('div')
    document.body.appendChild(host)
    const app = createApp({ setup: () => () => h(StatusDot, { pulse: true }) })
    app.mount(host)
    try {
      const dot = host.querySelector('span')
      expect(dot).not.toBeNull()
      expect([...dot!.attributes].some((attribute) => attribute.name === scopeId)).toBe(true)
    } finally {
      app.unmount()
      host.remove()
    }
  })
})
