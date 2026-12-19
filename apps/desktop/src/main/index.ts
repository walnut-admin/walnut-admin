import type { IWalnutAdminDesktopLoopbackStatus } from '@walnut/contract/desktop'
import type { DesktopDeviceKeyRegistration, DesktopEnvironment } from '../shared/desktop-api'
import type { DeviceWakeupInput } from './device-intent'
import type { DeviceKeyHandle } from './device-key'
import type { LoopbackServer } from './loopback'
import type { AutoUpdaterPort, UpdaterController } from './updater'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { extname, join, resolve, sep } from 'node:path'
import process from 'node:process'
import { AuthRoutes } from '@walnut/contract'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Notification,
  protocol,
  safeStorage,
  session,
} from 'electron'
import {
  IPC_DEEP_LINK_EVENT,
  IPC_DEEP_LINK_READY,
  IPC_DEVICE_ATTACHED,
  IPC_DEVICE_CONFIRM,
  IPC_DEVICE_INTENT_EVENT,
  IPC_DEVICE_INTENT_READY,
  IPC_DEVICE_KEY_INFO,
  IPC_GET_ENVIRONMENT,
  IPC_GET_LOOPBACK_STATUS,
  IPC_GET_VERSION,
  IPC_NOTIFY,
} from '../shared/ipc'
import {
  deepLinkReceiver,
  findDeepLink,
  handleDeepLink,
  parseDeepLink,
  registerProtocolClient,
} from './deeplink'
import { parseDeviceConfirmRequest } from './device-confirm'
import {
  createDeviceKeyApi,
  DeviceIntentController,
  DeviceKeyApiError,
  deviceKeyMaterialOf,
  parseDeviceIntentAttached,
  syncDeviceKey,
} from './device-intent'
import { DeviceKeyError, loadOrCreateDeviceKey } from './device-key'
import {
  ensureDesktopSummaryUserAgent,
  resolveDeviceApiEndpoint,
  resolveSummaryPublicKeys,
} from './device-summary'
import { localIntentQueue, resolveLocalApiAllowedOrigins } from './local-api'
import { DEFAULT_BACKEND_ORIGIN, parseLocalPorts, startLoopbackServer } from './loopback'
import { createUnavailableLoopbackStatus } from './loopback-status'
import {
  applyNavigationSecurity,
  applySessionSecurity,
  isAllowedNavigation,
  isTrustedSender,
} from './security'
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

const FALLBACK_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
}

function registerAppProtocol(): void {
  // 主窗口使用独立持久化分区（persist:desktop）；自定义协议处理器必须注册在该分区的
  // session 上，否则窗口导航 walnut:// 会以 ERR_FAILED 失败（protocol.handle 默认只挂
  // 默认 session），loopback 起不来时的内置兜底页永远打不开。
  session.fromPartition(DESKTOP_SESSION_PARTITION).protocol.handle(APP_SCHEME, async (request) => {
    try {
      const { pathname } = new URL(request.url)
      let decoded: string
      try {
        decoded = decodeURIComponent(pathname)
      } catch {
        return new Response('Bad Request', { status: 400 })
      }
      const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '')
      const filePath = join(RENDERER_DIR, relative)
      // 目录穿越守卫：join 会归一化 `..`，归一化后必须仍落在 dist/renderer 内。
      if (!filePath.startsWith(`${RENDERER_DIR}${sep}`))
        return new Response('Forbidden', { status: 403 })

      try {
        const body = await readFile(filePath)
        return new Response(body, {
          headers: {
            'content-type':
              FALLBACK_MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          },
        })
      } catch {
        return new Response('Not Found', { status: 404 })
      }
    } catch (error) {
      console.error(`[desktop] 内置壳页协议处理失败：${String(error)}`)
      return new Response('Internal Error', { status: 500 })
    }
  })
}

let mainWindow: BrowserWindow | null = null
let loopback: LoopbackServer | null = null
/** bootstrap 完成（loopback / 窗口 / 深链 sink 就绪）前不创建窗口、不投递深链。 */
let bootstrapReady = false
/** second-instance / open-url 可能早于 bootstrap 完成：先排队，就绪后按到达顺序投递。 */
const pendingIncomingDeepLinks: string[] = []
const MAX_PENDING_INCOMING_DEEP_LINKS = 20
/** 当前窗口应加载的地址（托盘重建窗口时复用）。 */
let windowEntryUrl = `${APP_SCHEME}://${APP_HOST}/index.html`
/** 允许导航 / IPC 的壳 origin（loopback 服务不可用时退化为内置协议 origin）。 */
let shellOrigin = `${APP_SCHEME}://${APP_HOST}`
/** loopback 诊断状态快照；启动前 / loopback 失败时是 unavailable 兜底形状。 */
let loopbackStatus: IWalnutAdminDesktopLoopbackStatus = createUnavailableLoopbackStatus([])

/** 本机设备密钥（私钥只在主进程内存；文件经 safeStorage 加密）。 */
let deviceKeyHandle: DeviceKeyHandle | null = null

/** 设备密钥注册对账状态（壳内 renderer 注册 / 测试注入凭据的 sync 会更新）。 */
let deviceKeyRegistration: DesktopDeviceKeyRegistration = 'unavailable'

/** 设备登录 intent 控制器：深链 / loopback 的统一确认入口。 */
let deviceIntentController: DeviceIntentController | null = null

/** 控制器创建前到达的唤醒（second-instance 可能早于 whenReady 完成），创建后按序补投。 */
const pendingDeviceWakeups: DeviceWakeupInput[] = []

/**
 * 加载 / 生成设备密钥。必须在 `app.ready` 之后调用（safeStorage 在部分平台此时才可用）；
 * 失败只禁用设备登录，不影响壳启动，也不静默改成明文存储。
 */
async function loadDeviceIdentity(): Promise<void> {
  try {
    const { handle, created } = await loadOrCreateDeviceKey({
      userDataDir: app.getPath('userData'),
      safeStorage,
    })

    deviceKeyHandle = handle
    deviceKeyRegistration = 'pending'
    console.log(`[desktop/device] 设备密钥${created ? '已生成' : '已加载'} keyId=${handle.keyId}`)
  } catch (error) {
    deviceKeyHandle = null
    deviceKeyRegistration = 'unavailable'
    // 只打机器可读分类，不打文件路径 / 底层错误原文（可能含 userData 路径）。
    const code = error instanceof DeviceKeyError ? error.code : 'unknown'
    console.error(`[desktop/device] 设备密钥不可用 code=${code}；设备一键登录已禁用`)
  }
}

/**
 * 设备密钥注册对账（40066 → list → rotate / revoke → register）；只在显式提供
 * `DESKTOP_DEVICE_KEY_SYNC_TOKEN` 时运行（harness / e2e 注入 AT）。生产由壳内
 * renderer 持 AT 注册；凭据只进本次请求头，不落盘、不写日志。
 */
async function syncDeviceRegistration(): Promise<void> {
  const handle = deviceKeyHandle
  const accessToken = process.env.DESKTOP_DEVICE_KEY_SYNC_TOKEN
  if (handle === null || accessToken === undefined || accessToken.trim() === '') return

  const endpointBase = process.env.DESKTOP_BACKEND_ORIGIN ?? DEFAULT_BACKEND_ORIGIN

  try {
    const api = createDeviceKeyApi({ endpointBase, accessToken })
    const outcome = await syncDeviceKey(api, deviceKeyMaterialOf(handle))
    deviceKeyRegistration = outcome
    console.log(`[desktop/device] 密钥注册对账完成 outcome=${outcome}`)
  } catch (error) {
    deviceKeyRegistration = 'failed'
    const code =
      error instanceof DeviceKeyApiError
        ? String(error.code ?? `http-${error.status}`)
        : 'network-error'
    console.error(`[desktop/device] 密钥注册对账失败 code=${code}`)
  }
}

/** 深链 / loopback 统一的唤醒入口（控制器未就绪时先排队）。 */
function routeDeviceWakeup(input: DeviceWakeupInput): void {
  if (deviceIntentController === null) {
    pendingDeviceWakeups.push(input)
    return
  }

  void deviceIntentController.receiveWakeup(input)
}

/** 所有深链入口（argv / second-instance / open-url）都走这里：聚焦 + 投递 + 设备确认。 */
function handleIncomingDeepLink(url: string): void {
  if (!bootstrapReady) {
    if (pendingIncomingDeepLinks.length >= MAX_PENDING_INCOMING_DEEP_LINKS) {
      pendingIncomingDeepLinks.shift()
      console.warn('[desktop/deeplink] dropped reason=queue-full stage=bootstrap')
    }
    pendingIncomingDeepLinks.push(url)
    return
  }

  handleDeepLink(url, focusMainWindow, deepLinkReceiver, {
    onDeviceIntent: (link) => {
      routeDeviceWakeup({
        intentId: link.intent,
        challenge: link.challenge,
        source: 'deeplink',
        ref: link.ref,
      })
    },
  })
}

/** 校验 IPC 发送方（与既有 handler 同口径）。 */
function assertTrustedIpcSender(event: Electron.IpcMainInvokeEvent, action: string): void {
  const senderUrl = event.senderFrame?.url ?? ''
  if (!isTrustedSender(senderUrl, shellOrigin)) {
    throw new Error(`[desktop] ${action} 来自不可信发送方：${senderUrl}`)
  }
}

function focusMainWindow(): void {
  // bootstrap 未完成时不要提前建窗（loopback / 安全策略尚未就绪）。
  if (!bootstrapReady) return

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

  applyNavigationSecurity(window.webContents, {
    loopbackOrigin: shellOrigin,
    // 壳内页面（如登录页的设备登录按钮）用 location.assign 打开自有深链；只接管白名单内
    // 的 auth/device，其余导航仍按外链拦截。接管后与 OS 深链走同一投递 / 确认链路。
    handleInternalDeepLink: (url) => {
      const parsed = parseDeepLink(url)
      if (!parsed.ok || parsed.link.route !== 'auth/device') return false
      handleIncomingDeepLink(url)
      return true
    },
  })

  window.webContents.on('did-finish-load', () => {
    console.log(`[desktop] renderer 加载完成：${window.webContents.getURL()}`)
  })
  window.webContents.on('did-fail-load', (_event, code, description, url) => {
    console.error(`[desktop] renderer 加载失败（${code} ${description}）：${url}`)
  })
  // reload / 壳内导航会重建 renderer 上下文：旧订阅随页面消失，后续深链必须重新排队，
  // 等新页面的 preload 发出 ready 握手后再投递。只对真正会换文档的壳内导航标记 —— 被拦截的
  // 外链 / 内部深链 attempt 也会触发 did-start-loading，但 renderer 还活着，不能清 ready。
  window.webContents.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return
    if (!isAllowedNavigation(details.url, shellOrigin)) return
    deepLinkReceiver.markRendererNotReady()
    deviceIntentController?.markRendererNotReady()
  })
  window.webContents.on('render-process-gone', () => {
    deepLinkReceiver.markRendererNotReady()
    deviceIntentController?.markRendererNotReady()
  })
  window.on('closed', () => {
    deepLinkReceiver.markRendererNotReady()
    deviceIntentController?.markRendererNotReady()
    if (mainWindow === window) mainWindow = null
  })

  console.log(
    `[desktop] 主窗口创建成功：${WINDOW_TITLE}（${WINDOW_WIDTH}×${WINDOW_HEIGHT}），` +
      `Electron ${process.versions.electron} / Chromium ${process.versions.chrome}；入口 ${windowEntryUrl}`,
  )

  void window.loadURL(windowEntryUrl).catch((error: unknown) => {
    console.error(`[desktop] 主窗口 loadURL 失败（入口 ${windowEntryUrl}）：${String(error)}`)
  })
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
  // 只读信息面：不校验发送方（被读到也不构成副作用），站点 / 冒烟用例 / 兜底页都可直接调用。
  ipcMain.handle(IPC_GET_VERSION, () => app.getVersion())
  ipcMain.handle(IPC_GET_ENVIRONMENT, () => buildEnvironment())
  // loopback 状态是只读无副作用面，但比版本 / 环境信息更接近本机运行面：仍按壳 origin
  // 校验发送方（含兜底页自定义协议 origin），形状本身也收敛为公开运行事实。
  ipcMain.handle(IPC_GET_LOOPBACK_STATUS, (event) => {
    assertTrustedIpcSender(event, 'loopback status')
    return loopbackStatus
  })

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

  // 设备登录确认链路：只有壳 origin 可以订阅 / 请求签名 / 读公钥。
  ipcMain.handle(IPC_DEVICE_INTENT_READY, (event) => {
    assertTrustedIpcSender(event, 'device intent ready')
    return deviceIntentController?.markRendererReady() ?? 0
  })

  ipcMain.handle(IPC_DEVICE_CONFIRM, async (event, payload: unknown) => {
    assertTrustedIpcSender(event, 'device confirm')
    const controller = deviceIntentController
    if (controller === null) return { ok: false, reason: 'unavailable' }

    // 只读 intentId + decision；renderer 附带的 origin / account / matchCode 在这里丢弃。
    const parsed = parseDeviceConfirmRequest(payload)
    if (parsed === null) return { ok: false, reason: 'invalid-request' }

    return controller.confirm(parsed.intentId, parsed.decision)
  })

  ipcMain.handle(IPC_DEVICE_ATTACHED, async (event, payload: unknown) => {
    assertTrustedIpcSender(event, 'device attached')
    const intentId = parseDeviceIntentAttached(payload)
    if (intentId === null) return false

    return deviceIntentController?.notifyAttached(intentId) ?? false
  })

  ipcMain.handle(IPC_DEVICE_KEY_INFO, (event) => {
    assertTrustedIpcSender(event, 'device key info')
    return (
      deviceIntentController?.getDeviceKeyInfo() ?? {
        available: false,
        keyId: null,
        publicKey: null,
        alg: null,
        registration: deviceKeyRegistration,
      }
    )
  })
}

/**
 * 去掉 UA 里的 `Electron/<version>`：后端按 ua-parser-js 的 browser.name 做白名单，Electron 默认
 * UA 会被识别成 Electron（40602）。去掉后仍是 Chrome-like 且保留 `<appName>/<appVersion>`
 * （即 `@walnut/desktop/<semver>`）；主进程 fetch 不继承 fallback，摘要请求需显式注入。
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

  // 设备密钥必须在 app.ready 之后加载（safeStorage 的 Linux 后端此时才稳定）。
  // 失败只禁用设备一键登录，不阻塞壳启动。
  await loadDeviceIdentity()

  const configuredLoopbackPorts = parseLocalPorts(process.env.DESKTOP_LOCAL_PORTS)
  loopbackStatus = createUnavailableLoopbackStatus(configuredLoopbackPorts)

  try {
    loopback = await startLoopbackServer({
      distDir: resolveAdminDistDir(),
      backendOrigin: process.env.DESKTOP_BACKEND_ORIGIN,
      socketOrigin: process.env.DESKTOP_SOCKET_ORIGIN,
      // ADR 0042：固定发现端口按 contract 顺序绑定；`DESKTOP_LOCAL_PORTS` 只给开发 / 内网覆盖。
      ports: configuredLoopbackPorts,
      // `DESKTOP_LOCAL_API=0` 完全关闭本地发现面（深链保留），不随机换发现端口。
      localApi: process.env.DESKTOP_LOCAL_API !== '0',
      adminOrigins: resolveLocalApiAllowedOrigins(process.env.DESKTOP_ADMIN_ORIGINS),
    })
    loopbackStatus = loopback.status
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
    // 只有实际 loopback 服务启动后才允许剪贴板写入；兜底自定义协议 / dev URL 不传。
    loopbackServerOrigin: loopback?.url,
  })
  registerIpcHandlers()

  // 摘要公钥 / 端点都 fail-closed：缺公钥或端点非法时，确认框只显示 intentId + 拒绝。
  const summaryEndpoint = resolveDeviceApiEndpoint(
    process.env.DESKTOP_BACKEND_ORIGIN ?? DEFAULT_BACKEND_ORIGIN,
    AuthRoutes.DEVICE_INTENT_SUMMARY,
    process.env.DESKTOP_SUMMARY_ENDPOINT,
  )
  const summaryPublicKeys = resolveSummaryPublicKeys(process.env.DESKTOP_SUMMARY_PUBLIC_KEY)
  if (summaryEndpoint === null || summaryPublicKeys.length === 0) {
    console.warn(
      '[desktop/device] 摘要端点或公钥未配置（DESKTOP_SUMMARY_ENDPOINT / DESKTOP_SUMMARY_PUBLIC_KEY）；' +
        '设备登录摘要按不可用处理',
    )
  }

  deviceIntentController = new DeviceIntentController({
    summaryEndpoint,
    summaryPublicKeys,
    // 主进程全局 fetch 默认 UA 不含 `@walnut/desktop/<semver>`，会被 Bot 守卫步骤 2 判 40608；
    // 显式注入规范化后的壳 UA，并保证第一方桌面端 token 存在（缺 token 时补当前版本）。
    getSummaryUserAgent: () =>
      ensureDesktopSummaryUserAgent(app.userAgentFallback, app.getVersion()),
    getDeviceKey: () => deviceKeyHandle,
    registrationState: () => deviceKeyRegistration,
    showDialog: (options) => dialog.showMessageBox(options),
    sendToRenderer: (event) => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed())
        return false
      mainWindow.webContents.send(IPC_DEVICE_INTENT_EVENT, event)
      return true
    },
    log: (message) => console.info(message),
  })

  // 控制器创建前到达的深链唤醒（second-instance 早于 ready）按序补投。
  while (pendingDeviceWakeups.length > 0) {
    const wakeup = pendingDeviceWakeups.shift()
    if (wakeup !== undefined) void deviceIntentController.receiveWakeup(wakeup)
  }

  // 深链只投递给主窗。窗口不存在 / 已销毁时返回 false，接收器会把事件留在队列里，
  // 等窗口重建 + renderer 重新握手后再投递（不静默丢）。
  deepLinkReceiver.setSink((link) => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed())
      return false
    mainWindow.webContents.send(IPC_DEEP_LINK_EVENT, link)
    return true
  })

  // loopback 唤醒（H2）与深链统一进控制器；队列投递成功即出队，确认终态由控制器负责。
  localIntentQueue.setSink((intent) => {
    if (deviceIntentController === null) return false
    routeDeviceWakeup({
      intentId: intent.intentId,
      challenge: intent.challenge,
      source: 'loopback',
      ref: intent.ref,
    })
    return true
  })

  createMainWindow()
  bootstrapReady = true

  // Windows 直接带协议 URL 启动时（未运行实例），URL 在 process.argv 里；
  // 同时补投 bootstrap 完成前由 second-instance / open-url 排队的深链（按到达顺序）。
  const initialLink = findDeepLink(process.argv)
  if (initialLink) handleIncomingDeepLink(initialLink)
  const deferredLinks = pendingIncomingDeepLinks.splice(0)
  for (const deferredLink of deferredLinks) handleIncomingDeepLink(deferredLink)

  // 测试 / e2e 显式注入凭据时才做注册对账；生产由壳内 renderer 持 AT 注册。
  void syncDeviceRegistration()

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

  console.log(`[desktop] 壳就绪：version=${app.getVersion()}，origin=${shellOrigin}`)
}

// 单实例锁：第二次启动不建新窗口，聚焦已有窗口；带 deep link 时统一走解析 / 投递入口。
const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    const link = findDeepLink(argv)
    if (link) handleIncomingDeepLink(link)
    // bootstrap 完成前不提前建窗；主窗会在 bootstrap 里创建并显示。
    else if (bootstrapReady) focusMainWindow()
  })

  // macOS 的协议入口（不做 macOS 分发，但事件注册是无害的）。
  app.on('open-url', (event, url) => {
    event.preventDefault()
    handleIncomingDeepLink(url)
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
    deviceIntentController?.dispose()
    deviceIntentController = null
    localIntentQueue.setSink(null)
    void loopback?.close()
  })
}
