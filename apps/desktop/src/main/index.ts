import { join, sep } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, ipcMain, net, protocol } from 'electron'
import { IPC_GET_VERSION } from '../shared/ipc'
import { createMainWindowOptions, WINDOW_HEIGHT, WINDOW_TITLE, WINDOW_WIDTH } from './window'

/**
 * 本地渲染产物的自定义协议。
 *
 * 红线：**不用 file:// 加载本地页面**（file:// 下的 XSS 能读全盘）。主进程把 dist/renderer
 * 挂在一个 standard + secure 的协议下，页面拿到的是正常 origin，与将来塞入 admin dist 的
 * 形态一致（history 路由的 fallback 也挂在这一层，见 P2 / P0 侦察）。
 */
const APP_SCHEME = 'walnut'
const APP_HOST = 'bundle'
const RENDERER_DIR = join(__dirname, '../renderer')

// 必须在 app ready 之前注册；standard + secure 让模块脚本与 fetch 正常工作。
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
])

function registerAppProtocol(): void {
  protocol.handle(APP_SCHEME, (request) => {
    const { pathname } = new URL(request.url)
    const decoded = decodeURIComponent(pathname)
    const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '')
    const filePath = join(RENDERER_DIR, relative)
    // 目录穿越守卫：join 会归一化 `..`，归一化后必须仍落在 dist/renderer 内。
    if (!filePath.startsWith(`${RENDERER_DIR}${sep}`))
      return new Response('Forbidden', { status: 403 })
    return net
      .fetch(pathToFileURL(filePath).toString())
      .catch(() => new Response('Not Found', { status: 404 }))
  })
}

let mainWindow: BrowserWindow | null = null

function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow(createMainWindowOptions(join(__dirname, '../preload/index.js')))
  mainWindow = window

  // 本批的窗口开在外链上没有任何业务理由；默认拒绝，P2 再按白名单放行。
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  window.webContents.on('did-finish-load', () => {
    console.log('[desktop] renderer 加载完成')
  })
  window.webContents.on('did-fail-load', (_event, code, description, url) => {
    console.error(`[desktop] renderer 加载失败（${code} ${description}）：${url}`)
  })
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null
  })

  console.log(
    `[desktop] 主窗口创建成功：${WINDOW_TITLE}（${WINDOW_WIDTH}×${WINDOW_HEIGHT}），` +
      `Electron ${process.versions.electron} / Chromium ${process.versions.chrome}`,
  )

  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) void window.loadURL(devUrl)
  else void window.loadURL(`${APP_SCHEME}://${APP_HOST}/index.html`)

  return window
}

// 单实例锁：第二次启动不建新窗口，聚焦已有窗口（Windows 平台惯例）。
const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  void app.whenReady().then(() => {
    registerAppProtocol()
    // 壳↔站点版本协商的第一块基石：preload 经 IPC 拿到的是**壳的版本**。
    ipcMain.handle(IPC_GET_VERSION, () => app.getVersion())
    createMainWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
    })
  })

  // Windows-first：窗口全部关闭即退出（macOS 的 activate 惯例留到 macOS 分期再开）。
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
