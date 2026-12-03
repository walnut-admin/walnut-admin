import type { Tray } from 'electron'
import { join } from 'node:path'
import process from 'node:process'
import { app, Tray as ElectronTray, Menu, nativeImage } from 'electron'
export interface TrayHandlers {
  showMainWindow: () => void
  quit: () => void
  log?: (message: string) => void
}

/**
 * 托盘（P2 最小形态）：图标 + 两项菜单（打开主窗 / 退出），双击 / 单击聚焦主窗。
 *
 * 刻意**不做**「关闭窗口后常驻托盘」：本批窗口关闭即退出（`window-all-closed` → quit），
 * 托盘只作为窗口存在期间的系统入口与退出通道。常驻模式需要连同「隐藏窗口 + 单实例重开」
 * 一起设计，留给后续批次。
 *
 * 图标来自 `resources/tray.png`（随源码提交，P3 打包时进 extraResources）；读取失败时
 * 返回 null 并记日志 —— 托盘是锦上添花，不能因为它让整个壳启动失败。
 */
export function createAppTray(handlers: TrayHandlers): Tray | null {
  const log = handlers.log ?? ((message: string) => console.info(message))
  const iconPath = app.isPackaged
    ? join(process.resourcesPath, 'tray.png')
    : join(app.getAppPath(), 'resources', 'tray.png')
  const image = nativeImage.createFromPath(iconPath)

  if (image.isEmpty()) {
    log(`[desktop/tray] 图标读取失败（${iconPath}），本进程不创建托盘`)
    return null
  }

  const tray = new ElectronTray(image)
  tray.setToolTip('Walnut Admin')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开主窗', click: handlers.showMainWindow },
      { type: 'separator' },
      { label: '退出', click: handlers.quit },
    ]),
  )
  tray.on('click', handlers.showMainWindow)
  tray.on('double-click', handlers.showMainWindow)

  return tray
}
