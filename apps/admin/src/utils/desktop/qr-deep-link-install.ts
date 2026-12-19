import type {
  IDesktopDeepLinkBridge,
  IDesktopQrDeepLinkController,
  IDesktopQrDeepLinkRouter,
  QrDeepLinkStore,
} from './qr-deep-link'
import { isNavigationFailure } from 'vue-router'
import { AppRouter } from '@/router/index'
import { mainoutConst } from '@/router/routes/mainout'
import {
  createDesktopQrDeepLinkController,
  qrDeepLinkStore,
  resetQrDeepLinkStoreOnPrincipalChange,
} from '@/utils/desktop/qr-deep-link'

/**
 * 壳内 QR 深链接线：订阅 `desktop.onDeepLink`，只把 `auth/qr` / `qr/confirm` 交给 QR 控制器
 * （`auth/device` 仍归设备登录控制器）。未登录时路由守卫重定向到 `/auth`，ticket 留内存槽，
 * 登录完成后由 `completeDesktopQrDeepLinkAfterAuth` 接续导航；真实路由只 push `QrConfirm`。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

interface DesktopBridgeWindow extends Window {
  desktop?: Partial<IDesktopDeepLinkBridge>
}

/** 只在桌面壳 preload 里返回深链桥；浏览器 / 测试环境返回 null。 */
export function getDesktopQrDeepLinkBridge(): IDesktopDeepLinkBridge | null {
  if (typeof window === 'undefined') return null

  const bridge = (window as DesktopBridgeWindow).desktop
  if (bridge === undefined || bridge === null || typeof bridge.onDeepLink !== 'function') {
    return null
  }

  return bridge as IDesktopDeepLinkBridge
}

function createAppRouterAdapter(): IDesktopQrDeepLinkRouter {
  return {
    isOnQrConfirmRoute: () => AppRouter.currentRoute.value.name === mainoutConst.qrConfirm.name,
    navigateToQrConfirm: async () => {
      await AppRouter.isReady()
      const failure = await AppRouter.push({ name: mainoutConst.qrConfirm.name })
      // Vue Router 对 aborted / cancelled / duplicated 导航 resolve 成 NavigationFailure（不抛错）：
      // 必须显式识别，交由控制器按导航失败处理（清待处理票、不标记 handled）。
      return !isNavigationFailure(failure)
    },
  }
}

export interface IInstallDesktopQrDeepLinkOptions {
  bridge?: IDesktopDeepLinkBridge | null
  router?: IDesktopQrDeepLinkRouter
  store?: QrDeepLinkStore
  log?: (message: string) => void
}

let installedQrDeepLink: {
  bridge: IDesktopDeepLinkBridge
  controller: IDesktopQrDeepLinkController
  dispose: () => void
} | null = null

/**
 * 装一次 QR 深链监听。重复调用（HMR / 重入）复用同一实例，返回同一个 dispose。
 * 未安装 / 浏览器环境时返回 no-op。
 */
export function installDesktopQrDeepLink(
  options: IInstallDesktopQrDeepLinkOptions = {},
): () => void {
  const bridge = options.bridge === undefined ? getDesktopQrDeepLinkBridge() : options.bridge
  if (bridge === null) return () => {}

  if (installedQrDeepLink !== null && installedQrDeepLink.bridge === bridge) {
    return installedQrDeepLink.dispose
  }

  installedQrDeepLink?.dispose()

  const controller = createDesktopQrDeepLinkController({
    bridge,
    store: options.store ?? qrDeepLinkStore,
    router: options.router ?? createAppRouterAdapter(),
    log: options.log,
  })

  const dispose = () => {
    controller.dispose()
    if (installedQrDeepLink?.controller === controller) installedQrDeepLink = null
  }

  installedQrDeepLink = { bridge, controller, dispose }
  return dispose
}

/**
 * 登录完成后由 auth store 调用：把未登录时收到、暂存在内存槽里的 QR 深链票接续到确认页。
 * 返回 true 表示有待处理深链（调用方不要再 `goIndex()` 把确认页冲掉）。
 * 浏览器 / 未安装监控时是 no-op。
 */
export async function completeDesktopQrDeepLinkAfterAuth(): Promise<boolean> {
  const installed = installedQrDeepLink
  if (installed === null) return false

  return installed.controller.resumePending()
}

/** 认证边界清态：登出 / 账号切换时清掉待处理深链与 handled 去重表。 */
export function resetDesktopQrDeepLinkState(): void {
  const store = installedQrDeepLink?.controller.store ?? qrDeepLinkStore
  store.reset()
}

/**
 * 登录主体变化时清深链状态（同主体 / 首次登录保留未登录期间收到的待处理票）。
 */
export function resetDesktopQrDeepLinkOnPrincipalChange(
  previousPrincipal: string | null | undefined,
  nextPrincipal: string | null | undefined,
): boolean {
  const store = installedQrDeepLink?.controller.store ?? qrDeepLinkStore
  return resetQrDeepLinkStoreOnPrincipalChange(store, previousPrincipal, nextPrincipal)
}
