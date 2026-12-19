import type { IWalnutAdminConstAppSettingForceQuitStrategy } from '@walnut/contract/setting'
import type { IWalnutAdminSocketEventDataMap } from '@walnut/contract/socket'
import { WalnutAdminConstAppSettingForceQuitStrategy as ForceQuitStrategy } from '@walnut/contract/setting'

/**
 * `force:quit` 策略分发（纯逻辑，单测不启动 socket）。
 * 服务端发 FORCE_QUIT 的前提一定是会话/RT 已被撤销（revokeSession 事件、kick、安全策略、
 * 握手发现 RT 已撤销），因此「立即退出」只能清本地：再调 `POST /auth/signout` 必然 40102。
 * 倒计时策略仍由弹窗走完用户交互后清本地（`Signout(false)`），同样不再调 signout API。
 */
export interface IForceQuitHandlerDeps {
  /** 立即退出：只清本地态并回登录页（不得再调 signout API） */
  signoutLocally: () => Promise<void> | void
  /** 打开倒计时弹窗；`showQuitButton=true` 时额外提供「立即退出」按钮 */
  openCountdownModal: (showQuitButton: boolean) => void
  log?: (strategy: IWalnutAdminConstAppSettingForceQuitStrategy) => void
}

export function createForceQuitHandler(deps: IForceQuitHandlerDeps) {
  return async (payload: IWalnutAdminSocketEventDataMap['force:quit']): Promise<void> => {
    deps.log?.(payload.strategy)

    switch (payload.strategy) {
      case ForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT:
        await deps.signoutLocally()
        break

      case ForceQuitStrategy.FORCE_COUNTDOWN_MODAL:
        deps.openCountdownModal(false)
        break

      case ForceQuitStrategy.MANUAL_COUNTDOWN_MODAL:
        deps.openCountdownModal(true)
        break
    }
  }
}
