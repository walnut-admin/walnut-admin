import { describe, expect, it } from 'vitest'
import { buildTrayMenuTemplate } from './tray-menu'

/** 菜单项的文字序列（分隔符记作 `---`），用来断言「增删了哪一项」 */
function labels(handlers: Parameters<typeof buildTrayMenuTemplate>[0]): string[] {
  return buildTrayMenuTemplate(handlers).map((item) =>
    item.type === 'separator' ? '---' : (item.label ?? ''),
  )
}

describe('buildTrayMenuTemplate', () => {
  it('有检查更新回调时：打开主窗 / 检查更新 / 退出（两组分隔符）', () => {
    expect(labels({ showMainWindow: () => {}, quit: () => {}, checkForUpdates: () => {} })).toEqual(
      ['打开主窗', '---', '检查更新', '---', '退出'],
    )
  })

  it('没有回调时不显示检查更新（早期调用 / 测试注入的形态）', () => {
    expect(labels({ showMainWindow: () => {}, quit: () => {} })).toEqual([
      '打开主窗',
      '---',
      '退出',
    ])
  })

  it('点击项接到对应回调', () => {
    const calls: string[] = []
    const template = buildTrayMenuTemplate({
      showMainWindow: () => calls.push('show'),
      quit: () => calls.push('quit'),
      checkForUpdates: () => calls.push('check'),
    })
    const clickOf = (label: string) => {
      const item = template.find((entry) => entry.label === label)
      expect(item?.click, `${label} 应当有 click`).toBeTypeOf('function')
      return item!.click as () => void
    }
    clickOf('打开主窗')()
    clickOf('检查更新')()
    clickOf('退出')()
    expect(calls).toEqual(['show', 'check', 'quit'])
  })
})
