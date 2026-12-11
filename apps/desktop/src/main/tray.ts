import type { Tray } from 'electron'
import type { TrayMenuHandlers } from './tray-menu'
import { join } from 'node:path'
import process from 'node:process'
import { app, Tray as ElectronTray, Menu, nativeImage } from 'electron'
import { buildTrayMenuTemplate } from './tray-menu'

export interface TrayHandlers extends TrayMenuHandlers {
  log?: (message: string) => void
}

/**
 * 托盘（最小形态 + 检查更新）：图标 + 菜单（打开主窗 / 检查更新 / 退出），
 * 双击 / 单击聚焦主窗。
 *
 * 刻意**不做**「关闭窗口后常驻托盘」：本批窗口关闭即退出（`window-all-closed` → quit），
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
  tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate(handlers)))
  tray.on('click', handlers.showMainWindow)
  tray.on('double-click', handlers.showMainWindow)

  return tray
}
