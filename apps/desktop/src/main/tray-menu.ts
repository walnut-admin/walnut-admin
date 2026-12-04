import type { MenuItemConstructorOptions } from 'electron'

/**
 * 托盘菜单的**纯模板构造**（不 import electron 运行时）。
 *
 * 单独成文件的原因：菜单项的增删要能被单测看见，而 `tray.ts` 顶层 import 了 `Tray` /
 * `Menu` / `nativeImage`，在普通 Node 的 vitest 里跑不起来（`electron` 解析到可执行文件路径）。
 * 这里只留 `import type`，编译后是空模块。
 */
export interface TrayMenuHandlers {
  showMainWindow: () => void
  quit: () => void
  /** 「检查更新」入口（P4）；未打包态由 updater 自己降级为只记日志 */
  checkForUpdates?: () => void
}

export function buildTrayMenuTemplate(handlers: TrayMenuHandlers): MenuItemConstructorOptions[] {
  const template: MenuItemConstructorOptions[] = [
    { label: '打开主窗', click: handlers.showMainWindow },
  ]
  if (handlers.checkForUpdates !== undefined) {
    template.push({ type: 'separator' }, { label: '检查更新', click: handlers.checkForUpdates })
  }
  template.push({ type: 'separator' }, { label: '退出', click: handlers.quit })
  return template
}
