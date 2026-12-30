import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-vue'
import { defineComponent, h } from 'vue'
import StatusDot from '../StatusDot.vue'

/**
 * 本文件只由 browser project 收集：`StatusDot` 的脉冲动画来自 `.vue` 的 `<style scoped>`
 * 与 UnoCSS 原子类（尺寸 / 圆角 / 条件动画类）。jsdom 不解析样式，无法验证 scoped keyframes
 * 与 `:class` 切换后的 computed style。
 */

async function mountStatusDot(props: { color?: string; pulse?: boolean } = {}) {
  const Root = defineComponent({
    setup: () => () => h(StatusDot, props),
  })
  const view = await render(Root)
  await expect.poll(() => view.container.querySelector('span')).not.toBeNull()
  const dot = view.container.querySelector<HTMLElement>('span')
  expect(dot).not.toBeNull()
  return dot!
}

describe('statusDot（scoped CSS + UnoCSS · 真实 Chromium）', () => {
  it('默认尺寸/圆角由 UnoCSS 生成，pulse 时 scoped keyframes 真正驱动动画', async () => {
    const dot = await mountStatusDot({ pulse: true, color: 'rgb(10, 20, 30)' })
    const style = getComputedStyle(dot)

    expect(style.display).toBe('inline-block')
    expect(style.width).toBe('8px')
    expect(style.height).toBe('8px')
    expect(style.borderRadius).toBe('9999px')
    expect(style.backgroundColor).toBe('rgb(10, 20, 30)')

    // 只有 `<style scoped>` 编译并挂上 `data-v-xxxx` 后，下面的选择器才会命中；
    // keyframes 名字也被 scoped 编译重写（pulse-dot-<hash>），证明不是未作用域的残留样式。
    expect([...dot.attributes].some((attribute) => attribute.name.startsWith('data-v-'))).toBe(true)
    expect(style.animationName).toMatch(/^pulse-dot-[0-9a-f]+$/)
    expect(style.animationDuration).toBe('1.2s')
    expect(style.animationIterationCount).toBe('infinite')
  })

  it('pulse 关闭时不应用 scoped 动画类（class 切换在真实样式下生效）', async () => {
    const dot = await mountStatusDot()
    const style = getComputedStyle(dot)

    expect(style.animationName).toBe('none')
    expect(dot.classList.contains('animate-pulse-dot')).toBe(false)
  })
})
