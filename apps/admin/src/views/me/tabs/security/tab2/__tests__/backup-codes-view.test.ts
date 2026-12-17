import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import BackupCodesView from '../BackupCodesView.vue'

/**
 * 备用码一次性展示组件：只渲染新码 + 恢复指引，拷贝 / 下载 / 完成由父级通过事件实现
 * （父级关闭弹窗即清空码，不会再次展示）。
 */
describe('mfaBackupCodesView（一次性备用码展示）', () => {
  let container: HTMLElement
  let app: ReturnType<typeof createApp> | null = null

  afterEach(() => {
    app?.unmount()
    app = null
    container?.remove()
  })

  function mount(
    handlers: { onCopy?: () => void; onDownload?: () => void; onDone?: () => void } = {},
  ) {
    container = document.createElement('div')
    document.body.appendChild(container)
    app = createApp({
      render: () =>
        h(BackupCodesView, {
          codes: ['AAAA-BBBB-CCCC', 'DDDD-EEEE-FFFF'],
          title: '新的备用码（仅展示一次）',
          hint: '请立即保存这些备用码；关闭窗口后将无法再次查看。',
          recoveryHint: '身份验证器丢失？请通过“换绑”重新绑定。',
          copyLabel: '复制',
          downloadLabel: '下载',
          doneLabel: '我已知悉',
          onCopy: handlers.onCopy ?? vi.fn(),
          onDownload: handlers.onDownload ?? vi.fn(),
          onDone: handlers.onDone ?? vi.fn(),
        }),
    })
    app.mount(container)
  }

  it('渲染新备用码列表、仅展示一次提示与丢失设备恢复指引', () => {
    mount()
    const text = container.textContent ?? ''
    expect(text).toContain('新的备用码（仅展示一次）')
    expect(text).toContain('AAAA-BBBB-CCCC')
    expect(text).toContain('DDDD-EEEE-FFFF')
    expect(text).toContain('关闭窗口后将无法再次查看')
    expect(text).toContain('换绑')
  })

  it('复制 / 下载 / 完成按钮分别触发事件（不把码写进日志）', async () => {
    const onCopy = vi.fn()
    const onDownload = vi.fn()
    const onDone = vi.fn()
    const consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map((method) =>
      vi.spyOn(console, method as 'log').mockImplementation(() => {}),
    )
    mount({ onCopy, onDownload, onDone })

    const click = async (testId: string) => {
      const button = container.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)
      expect(button, `${testId} 按钮存在`).not.toBeNull()
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await nextTick()
    }

    await click('mfa-backup-codes-copy')
    await click('mfa-backup-codes-download')
    await click('mfa-backup-codes-done')

    expect(onCopy).toHaveBeenCalledOnce()
    expect(onDownload).toHaveBeenCalledOnce()
    expect(onDone).toHaveBeenCalledOnce()

    for (const spy of consoleSpies) {
      const logged = spy.mock.calls.flat().map(String).join(' ')
      expect(logged).not.toContain('AAAA-BBBB-CCCC')
      expect(logged).not.toContain('DDDD-EEEE-FFFF')
      spy.mockRestore()
    }
  })
})
