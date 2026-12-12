import type { DesktopEnvironment } from '../shared/desktop-api'
import type { LoopbackServer } from './loopback'
import type { AutoUpdaterPort, UpdaterController } from './updater'
import { createRequire } from 'node:module'
import { join, resolve, sep } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, net, Notification, protocol, session } from 'electron'
import {
  IPC_DEEP_LINK_EVENT,
  IPC_DEEP_LINK_READY,
  IPC_GET_ENVIRONMENT,
  IPC_GET_VERSION,
  IPC_NOTIFY,
} from '../shared/ipc'
import { deepLinkReceiver, findDeepLink, handleDeepLink, registerProtocolClient } from './deeplink'
import { resolveLocalApiAllowedOrigins } from './local-api'
import { parseLocalPorts, startLoopbackServer } from './loopback'
import { applyNavigationSecurity, applySessionSecurity, isTrustedSender } from './security'
import { createAppTray } from './tray'
import { setupAutoUpdater } from './updater'
import {
  createMainWindowOptions,
  DESKTOP_SESSION_PARTITION,
  WINDOW_HEIGHT,
  WINDOW_TITLE,
  WINDOW_WIDTH,
} from './window'

/**
 * 本地渲染产物的自定义协议。
 *
 * 红线：**不用 file:// 加载本地页面**（file:// 下的 XSS 能读全盘）。主进程把 dist/renderer
 * 挂在一个 standard + secure 的协议下，页面拿到的是正常 origin。
 *
 * 起主窗口的**主形态**改为 loopback 服务（见 `./loopback.ts`，计划）：本协议只保留
 * 「loopback 服务起不来、且开发态没有 `ELECTRON_RENDERER_URL`」时的兜底壳页。
 * admin dist 缺失不会走到这里 —— loopback 仍会启动并返回 503 兜底页（见 loopback.ts）。
 */
const APP_SCHEME = 'walnut'
const APP_HOST = 'bundle'
const RENDERER_DIR = join(__dirname, '../renderer')

/**
 * electron-updater 是 CJS 包，`autoUpdater` 用 `Object.defineProperty` 导出 —— Node 对
 * `import` 的静态导出分析看不见它（打包态实测：解构出来的 `autoUpdater` 是
 * undefined，日志表现为 `Cannot set properties of undefined`）。主进程产物是 CJS，
 * 这里直接用 createRequire 拿 module.exports；未打包态不会走到这一行。
 */
const requireCjs = createRequire(__filename)

/**
 * admin 构建产物目录：
 * - 打包态：extraResources 把它拷到 `resources/admin/dist`，用 `process.resourcesPath` 解析；
 * - 开发态：相对定位到 `apps/admin/dist`（electron . 的 appPath 是 `apps/desktop`）；
 * - `DESKTOP_ADMIN_DIST` 显式覆盖两种模式（本地联调 / 冒烟用）。
 */
function resolveAdminDistDir(): string {
  if (process.env.DESKTOP_ADMIN_DIST) return process.env.DESKTOP_ADMIN_DIST
  if (app.isPackaged) return join(process.resourcesPath, 'admin', 'dist')
  return resolve(app.getAppPath(), '..', 'admin', 'dist')
}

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
let loopback: LoopbackServer | null = null
/** 当前窗口应加载的地址（托盘重建窗口时复用）。 */
let windowEntryUrl = `${APP_SCHEME}://${APP_HOST}/index.html`
/** 允许导航 / IPC 的壳 origin（loopback 服务不可用时退化为内置协议 origin）。 */
let shellOrigin = `${APP_SCHEME}://${APP_HOST}`

function focusMainWindow(): void {
  if (!mainWindow) {
    createMainWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow(createMainWindowOptions(join(__dirname, '../preload/index.js')))
  mainWindow = window

  applyNavigationSecurity(window.webContents, { loopbackOrigin: shellOrigin })

  window.webContents.on('did-finish-load', () => {
    console.log(`[desktop] renderer 加载完成：${window.webContents.getURL()}`)
  })
  window.webContents.on('did-fail-load', (_event, code, description, url) => {
    console.error(`[desktop] renderer 加载失败（${code} ${description}）：${url}`)
  })
  // reload / 导航会重建 renderer 上下文：旧订阅随页面消失，后续深链必须重新排队，
  // 等新页面的 preload 发出 ready 握手后再投递。
  window.webContents.on('did-start-loading', () => {
    deepLinkReceiver.markRendererNotReady()
  })
  window.webContents.on('render-process-gone', () => {
    deepLinkReceiver.markRendererNotReady()
  })
  window.on('closed', () => {
    deepLinkReceiver.markRendererNotReady()
    if (mainWindow === window) mainWindow = null
  })

  console.log(
    `[desktop] 主窗口创建成功：${WINDOW_TITLE}（${WINDOW_WIDTH}×${WINDOW_HEIGHT}），` +
      `Electron ${process.versions.electron} / Chromium ${process.versions.chrome}；入口 ${windowEntryUrl}`,
  )

  void window.loadURL(windowEntryUrl)
  return window
}

function buildEnvironment(): DesktopEnvironment {
  return {
    appVersion: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
  }
}

function registerIpcHandlers(): void {
  // 只读信息面：不校验发送方（被读到也不构成副作用），站点 / 冒烟用例都可直接调用。
  ipcMain.handle(IPC_GET_VERSION, () => app.getVersion())
  ipcMain.handle(IPC_GET_ENVIRONMENT, () => buildEnvironment())

  // renderer ready 握手：preload 在首个深链订阅者出现后调用。它会触发队列投递（有副作用），
  // 因此和 notify 一样校验发送方 origin。
  ipcMain.handle(IPC_DEEP_LINK_READY, (event) => {
    const senderUrl = event.senderFrame?.url ?? ''
    if (!isTrustedSender(senderUrl, shellOrigin))
      throw new Error(`[desktop] deep link ready 来自不可信发送方：${senderUrl}`)

    deepLinkReceiver.markRendererReady()
  })

  ipcMain.handle(IPC_NOTIFY, (event, payload: unknown) => {
    const senderUrl = event.senderFrame?.url ?? ''
    if (!isTrustedSender(senderUrl, shellOrigin))
      throw new Error(`[desktop] notify 来自不可信发送方：${senderUrl}`)

    const { title, body } = (payload ?? {}) as { title?: unknown; body?: unknown }
    if (typeof title !== 'string' || typeof body !== 'string')
      throw new TypeError('[desktop] notify 的 title / body 必须是字符串')

    if (!Notification.isSupported()) {
      console.warn('[desktop] 当前系统不支持 Notification，忽略本次通知')
      return
    }
    new Notification({
      title: title.slice(0, 120),
      body: body.slice(0, 500),
    }).show()
  })
}

/**
 * 去掉 UA 里的 `Electron/<version>` token。
 *
 * 后端 `WalnutAdminGuardSecurity` 按 ua-parser-js 的 browser.name 做白名单校验，Electron 的
 * 默认 UA 会被识别成 `Electron` 而不是 `Chrome`（实测 40602 User Agent Browser Not Acceptable，
 */
function normalizeUserAgent(): void {
  const original = app.userAgentFallback
  const normalized = original.replace(/\sElectron\/\S+/g, '')
  if (normalized !== original) {
    app.userAgentFallback = normalized
    console.log(`[desktop] UA 已规范化（移除 Electron token）：${normalized}`)
  }
}

/**
 * 自动更新：
 * - **未打包态零网络**：不 import electron-updater，只返回一个「不检查」的控制器；
 * - 打包态：用 createRequire 装载 electron-updater（dependencies 里的运行时依赖，由
 *   electron-builder 随包收录；`build.externalizeDeps` 默认把 dependencies 外置，
 */
async function setupUpdater(): Promise<UpdaterController> {
  const currentVersion = app.getVersion()

  if (!app.isPackaged) {
    return setupAutoUpdater({
      isPackaged: false,
      currentVersion,
      log: (message) => console.info(message),
    })
  }

  const { autoUpdater } = requireCjs('electron-updater') as { autoUpdater: AutoUpdaterPort }
  return setupAutoUpdater({
    isPackaged: true,
    currentVersion,
    autoUpdater,
    confirmInstall: async ({ version }) => {
      const { response } = await dialog.showMessageBox({
        type: 'info',
        title: '发现新版本',
        message: `Walnut Admin ${version} 已下载完成`,
        detail: `当前版本 ${currentVersion}。重启应用即可完成安装；选择「稍后」会在退出应用时自动安装。`,
        buttons: ['立即重启', '稍后'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      })
      return response === 0
    },
    log: (message) => console.info(message),
  })
}

async function bootstrap(): Promise<void> {
  // Windows 通知需要 AppUserModelID 才有正确的来源标识；与 electron-builder 的 appId 对齐。
  app.setAppUserModelId('com.walnut.admin.desktop')
  normalizeUserAgent()

  registerAppProtocol()
  registerProtocolClient(app)

  try {
    loopback = await startLoopbackServer({
      distDir: resolveAdminDistDir(),
      backendOrigin: process.env.DESKTOP_BACKEND_ORIGIN,
      socketOrigin: process.env.DESKTOP_SOCKET_ORIGIN,
      // ADR 0042：固定发现端口按 contract 顺序绑定；`DESKTOP_LOCAL_PORTS` 只给开发 / 内网覆盖。
      ports: parseLocalPorts(process.env.DESKTOP_LOCAL_PORTS),
      // `DESKTOP_LOCAL_API=0` 完全关闭本地发现面（深链保留），不随机换发现端口。
      localApi: process.env.DESKTOP_LOCAL_API !== '0',
      adminOrigins: resolveLocalApiAllowedOrigins(process.env.DESKTOP_ADMIN_ORIGINS),
    })
    windowEntryUrl = loopback.url
    shellOrigin = loopback.url
    console.log(
      loopback.localApiEnabled
        ? `[desktop] 本地发现面就绪：http://127.0.0.1:${loopback.discoveryPort}/v1/desktop/hello`
        : '[desktop] 本地发现面不可用（DESKTOP_LOCAL_API=0 或固定端口整组不可用）；深链仍可用',
    )
  } catch (error) {
    // loopback 起不来不阻塞窗口：退回内置壳页，并留下可诊断的日志。
    console.error(`[desktop] loopback 服务启动失败，回退内置壳页：${String(error)}`)
    const devUrl = process.env.ELECTRON_RENDERER_URL
    if (devUrl) {
      windowEntryUrl = devUrl
      shellOrigin = new URL(devUrl).origin
    }
  }

  applySessionSecurity(session.fromPartition(DESKTOP_SESSION_PARTITION), {
    loopbackOrigin: shellOrigin,
  })
  registerIpcHandlers()

  // 深链只投递给主窗。窗口不存在 / 已销毁时返回 false，接收器会把事件留在队列里，
  // 等窗口重建 + renderer 重新握手后再投递（不静默丢）。
  deepLinkReceiver.setSink((link) => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed())
      return false
    mainWindow.webContents.send(IPC_DEEP_LINK_EVENT, link)
    return true
  })

  createMainWindow()

  // 更新是锦上添花：模块缺失 / 初始化异常时降级为「不检查」，绝不让壳启动失败。
  let updater: UpdaterController = {
    enabled: false,
    checkForUpdates: async () => {
      console.warn('[desktop/updater] 更新模块不可用，本次检查被忽略')
    },
  }
  try {
    updater = await setupUpdater()
  } catch (error) {
    console.error(`[desktop/updater] 初始化失败，跳过自动更新：${String(error)}`)
  }

  const tray = createAppTray({
    showMainWindow: focusMainWindow,
    quit: () => app.quit(),
    checkForUpdates: () => {
      void updater.checkForUpdates()
    },
  })
  console.log(
    tray ? '[desktop] 托盘已创建（菜单：打开主窗 / 检查更新 / 退出）' : '[desktop] 托盘未创建',
  )

  // Windows 直接带协议 URL 启动时（未运行实例），URL 在 process.argv 里。
  const initialLink = findDeepLink(process.argv)
  if (initialLink) handleDeepLink(initialLink, focusMainWindow)

  console.log(`[desktop] 壳就绪：version=${app.getVersion()}，origin=${shellOrigin}`)
}

// 单实例锁：第二次启动不建新窗口，聚焦已有窗口；带 deep link 时记录 URL（只做聚焦）。
const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    const link = findDeepLink(argv)
    if (link) handleDeepLink(link, focusMainWindow)
    else focusMainWindow()
  })

  // macOS 的协议入口（不做 macOS 分发，但事件注册是无害的）。
  app.on('open-url', (event, url) => {
    event.preventDefault()
    handleDeepLink(url, focusMainWindow)
  })

  // 证书错误一律不放行：默认就是拒绝，这里显式拦下是为了防止将来有人加「放行」分支。
  app.on('certificate-error', (event, _webContents, url, error, _certificate, callback) => {
    event.preventDefault()
    callback(false)
    console.error(`[desktop/security] 拒绝证书错误：${url}（${error}）`)
  })

  void app
    .whenReady()
    .then(bootstrap)
    .catch((error: unknown) => {
      console.error(`[desktop] 启动失败：${String(error)}`)
      app.quit()
    })

  // Windows-first：窗口全部关闭即退出（托盘常驻模式本批不做）。
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('will-quit', () => {
    void loopback?.close()
  })
}
