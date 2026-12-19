import { WalnutAdminConstAppSettingForceQuitStrategy as ForceQuitStrategy } from '@walnut/contract/setting'
import { describe, expect, it, vi } from 'vitest'
import { createForceQuitHandler } from '../force-quit'

describe('force:quit 策略分发：服务端已撤会话时只做本地登出', () => {
  function makeHandler() {
    const signoutLocally = vi.fn(async () => undefined)
    const openCountdownModal = vi.fn()
    const log = vi.fn()
    const handler = createForceQuitHandler({ signoutLocally, openCountdownModal, log })
    return { handler, signoutLocally, openCountdownModal, log }
  }

  it('force-immediate-signout ⇒ 只走本地登出（不再发 signout API），不走弹窗', async () => {
    const h = makeHandler()

    await h.handler({ strategy: ForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT })

    expect(h.signoutLocally).toHaveBeenCalledOnce()
    expect(h.openCountdownModal).not.toHaveBeenCalled()
    expect(h.log).toHaveBeenCalledWith(ForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT)
  })

  it('force-countdown-modal ⇒ 打开无「立即退出」按钮的倒计时弹窗', async () => {
    const h = makeHandler()

    await h.handler({ strategy: ForceQuitStrategy.FORCE_COUNTDOWN_MODAL })

    expect(h.openCountdownModal).toHaveBeenCalledExactlyOnceWith(false)
    expect(h.signoutLocally).not.toHaveBeenCalled()
  })

  it('manual-countdown-modal ⇒ 打开带「立即退出」按钮的倒计时弹窗', async () => {
    const h = makeHandler()

    await h.handler({ strategy: ForceQuitStrategy.MANUAL_COUNTDOWN_MODAL })

    expect(h.openCountdownModal).toHaveBeenCalledExactlyOnceWith(true)
    expect(h.signoutLocally).not.toHaveBeenCalled()
  })
})
