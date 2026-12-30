import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-vue'
import { defineComponent, h } from 'vue'
import CodeBlock from '../CodeBlock.vue'

/**
 * 本文件只由 browser project 收集：`CodeBlock` 的表头吸顶依赖 UnoCSS 生成的真实样式
 * （`position: sticky; top: 0`）与真实滚动容器。jsdom 不做样式/布局计算，无法验证这里的
 * `getComputedStyle`、滚动后的 `getBoundingClientRect` 与 `pre` 的横向滚动。
 */

const SCROLLER_HEIGHT = 220
const CONTENT_ABOVE = 140
const LONG_LINE = `const answer = '${'x'.repeat(160)}'`
const CODE = Array.from({ length: 30 }, (_, index) => `${LONG_LINE} // ${index}`).join('\n')

/** CodeBlock 模板里的 `<WIcon>` 是构建期自动注册的；测试显式给一个只占位的组件。 */
const WIconStub = defineComponent({
  name: 'WIcon',
  setup: () => () => h('span', { 'data-testid': 'w-icon-stub' }),
})

async function mountCodeBlock() {
  const Root = defineComponent({
    setup() {
      return () =>
        h(
          'div',
          {
            class: 'messages-container',
            'data-testid': 'messages-container',
            style: {
              height: `${SCROLLER_HEIGHT}px`,
              width: '640px',
              overflowY: 'auto',
            },
          },
          [
            h('div', { style: { height: `${CONTENT_ABOVE}px` } }, 'messages above'),
            h(CodeBlock, { language: 'typescript', code: CODE, skipHighlight: true }),
            h('div', { style: { height: '1200px' } }, 'messages below'),
          ],
        )
    },
  })

  const view = await render(Root, {
    global: {
      components: { WIcon: WIconStub },
    },
  })

  await expect.element(view.getByText('复制', { exact: true })).toBeVisible()

  const scroller = view.container.querySelector<HTMLElement>('.messages-container')
  const block = view.container.querySelector<HTMLElement>('.code-block')
  const header = view.container.querySelector<HTMLElement>('.code-block-header')
  const pre = view.container.querySelector<HTMLElement>('pre')
  expect(scroller).not.toBeNull()
  expect(block).not.toBeNull()
  expect(header).not.toBeNull()
  expect(pre).not.toBeNull()

  return { scroller: scroller!, block: block!, header: header!, pre: pre! }
}

function nextFrame() {
  return new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  })
}

describe('codeBlock（UnoCSS 样式 · 真实 Chromium）', () => {
  it('表头/代码区由 UnoCSS 生成的样式真实生效（position / flex / 边框 / 内边距 / 横向滚动）', async () => {
    const { header, pre } = await mountCodeBlock()

    const headerStyle = getComputedStyle(header)
    // 吸顶与布局：只有 UnoCSS 的 `sticky top-0 z-1 flex items-center justify-between ...` 被生成才成立
    expect(headerStyle.position).toBe('sticky')
    expect(headerStyle.top).toBe('0px')
    expect(headerStyle.display).toBe('flex')
    expect(headerStyle.justifyContent).toBe('space-between')
    expect(headerStyle.alignItems).toBe('center')
    expect(headerStyle.zIndex).toBe('1')
    expect(headerStyle.borderBottomWidth).toBe('1px')
    expect(headerStyle.borderBottomStyle).toBe('solid')
    expect(headerStyle.paddingLeft).toBe('16px')
    expect(headerStyle.paddingTop).toBe('8px')

    const preStyle = getComputedStyle(pre)
    expect(preStyle.overflowX).toBe('auto')
    expect(preStyle.paddingLeft).toBe('16px')
    expect(preStyle.fontSize).toBe('13px')
    expect(preStyle.marginTop).toBe('0px')
    // 超长行在代码块内横向滚动，而不是把表格/页面撑宽
    expect(pre.scrollWidth).toBeGreaterThan(pre.clientWidth)
  })

  it('滚动真实容器时表头吸顶，滚动回顶后复位', async () => {
    const { scroller, block, header } = await mountCodeBlock()
    await nextFrame()

    const scrollerRect = scroller.getBoundingClientRect()
    const headerRectBefore = header.getBoundingClientRect()
    const blockRectBefore = block.getBoundingClientRect()
    expect(blockRectBefore.top).toBeGreaterThan(scrollerRect.top + 100)
    expect(Math.abs(headerRectBefore.top - blockRectBefore.top)).toBeLessThanOrEqual(2)

    // 让代码块顶部滚出容器 60px：没有 sticky 时表头会跟着一起滚出去
    scroller.scrollTop = CONTENT_ABOVE + 60
    await nextFrame()
    await expect.poll(() => scroller.scrollTop).toBeGreaterThan(CONTENT_ABOVE)

    const headerRectAfter = header.getBoundingClientRect()
    const blockRectAfter = block.getBoundingClientRect()
    const scrollerRectAfter = scroller.getBoundingClientRect()

    expect(blockRectAfter.top).toBeLessThan(scrollerRectAfter.top - 20)
    // sticky 把表头钉在容器顶部，而不是跟随代码块滚走
    expect(Math.abs(headerRectAfter.top - scrollerRectAfter.top)).toBeLessThanOrEqual(2)
    expect(headerRectAfter.top - blockRectAfter.top).toBeGreaterThan(20)
    expect(headerRectAfter.bottom).toBeLessThanOrEqual(scrollerRectAfter.bottom)

    // 滚回顶部后表头回到代码块顶部（sticky 是相对滚动容器的，不是永久 fixed）
    scroller.scrollTop = 0
    await nextFrame()
    await expect.poll(() => scroller.scrollTop).toBe(0)
    const headerRectReset = header.getBoundingClientRect()
    expect(Math.abs(headerRectReset.top - block.getBoundingClientRect().top)).toBeLessThanOrEqual(2)
  })
})
