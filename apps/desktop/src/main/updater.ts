/**
 * 自动更新（P4）：electron-updater 的**纯逻辑接线**。
 *
 * 为什么本模块不 import electron / electron-updater：两条硬约束。
 * ① 单元测试跑在普通 Node（vitest）里，import `electron` 只会拿到可执行文件路径、而不是 API；
 * ② 未打包（dev）形态必须**零网络**：只 import 本模块不会建立任何 updater 实例，
 *    真正的 autoUpdater 由 `index.ts` 在 `app.isPackaged` 分支里用 `createRequire` 装载后注入
 *    （electron-updater 是 CJS，`import()` 的静态导出分析看不见 `autoUpdater`，见 index.ts 注释）。
 *
 * 更新通道：electron-builder.yml 的 publish = github（owner/repo 写死，取自 git origin）。
 * 打包态的 `resources/app-update.yml` 由 electron-builder 生成，electron-updater 据此
 * 走 GitHub Releases：查 `/releases/latest` → 下载同一 Release 资产里的 latest.yml →
 * 按 latest.yml 的 sha512 校验并下载安装器 → NSIS 静默升级。因此 CI 必须把
 * `latest.yml` / `*.exe` / `*.exe.blockmap` 三件套挂到**非 draft、非 prerelease** 的 Release 上。
 *
 * 签名口径（D5）：第一版不签名。Windows NSIS 上 electron-updater 不强制校验发布者签名
 * （macOS 的 Squirrel.Mac 才强制）；`verifyUpdateCodeSignature` 默认只在配置了 publisherName
 * 时生效，本仓不配，故与未签名交付自洽。
 */

/** 首次检查的延迟：避开启动时的窗口 / loopback 初始化，几秒后再动网络。 */
export const UPDATER_FIRST_CHECK_DELAY_MS = 8_000

/** 托盘「检查更新」重复点击时，至少间隔这么久才发起下一次（毫秒）。 */
export const UPDATER_MANUAL_CHECK_COOLDOWN_MS = 60_000

/** 下载进度日志的步长（百分点）：electron-updater 每秒会发多次，逐条打会刷屏。 */
export const UPDATER_PROGRESS_LOG_STEP = 10

export type UpdaterEventName =
  | 'checking-for-update'
  | 'update-available'
  | 'update-not-available'
  | 'download-progress'
  | 'update-downloaded'
  | 'error'

/** electron-updater 事件载荷的最小结构（只声明本模块用到的字段）。 */
export interface UpdateInfoLike {
  version: string
}

export interface UpdateProgressLike {
  percent: number
  transferred: number
  total: number
  bytesPerSecond: number
}

export interface UpdateDownloadedLike {
  version: string
}

/**
 * autoUpdater 的最小可注入面。
 *
 * 真实实现是 `electron-updater` 的 `AppUpdater`；测试注入假对象即可断言
 * 「未打包不调 checkForUpdates」「下载完成才 quitAndInstall」这类行为，不需要 Electron。
 */
export interface AutoUpdaterPort {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  logger: unknown
  on: (event: UpdaterEventName, listener: (...args: any[]) => void) => unknown
  checkForUpdates: () => Promise<unknown>
  quitAndInstall: () => void
}

interface UpdaterHostBase {
  /** 当前壳版本（`app.getVersion()`） */
  currentVersion: string
  log?: (message: string) => void
  /** 首次检查的定时器（测试注入；默认 setTimeout） */
  schedule?: (task: () => void, delayMs: number) => unknown
  /** 手动检查的冷却时间（测试可调小） */
  manualCheckCooldownMs?: number
}

export interface UpdaterDevHost extends UpdaterHostBase {
  isPackaged: false
}

export interface UpdaterPackagedHost extends UpdaterHostBase {
  isPackaged: true
  autoUpdater: AutoUpdaterPort
  /**
   * 更新下载完成后的确认。返回 true = 立即重启安装（quitAndInstall）。
   * 生产实现是 `dialog.showMessageBox`；测试注入固定答案。
   */
  confirmInstall: (input: { version: string; currentVersion: string }) => Promise<boolean>
}

export type UpdaterHost = UpdaterDevHost | UpdaterPackagedHost

export interface UpdaterController {
  /** false = 未打包态，只有日志、永远不发起网络请求 */
  readonly enabled: boolean
  /** 托盘「检查更新」入口；未打包态只记日志 */
  checkForUpdates: () => Promise<void>
}

/** 字节数的可读形态（进度日志用；保留一位小数） */
export function formatMegabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '?'
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 下载进度的一行日志（纯函数，便于单测） */
export function formatDownloadProgress(progress: UpdateProgressLike): string {
  const percent = Number.isFinite(progress.percent) ? progress.percent.toFixed(1) : '?'
  return (
    `${percent}%（${formatMegabytes(progress.transferred)} / ${formatMegabytes(progress.total)}，` +
    `${formatMegabytes(progress.bytesPerSecond)}/s）`
  )
}

/**
 * 是否该为这次进度打日志：首次一定打，之后每跨过一个 10% 打一次，100% 必打。
 * 返回 `null` = 不打印；否则返回新的「上次打印百分比」。
 */
export function nextProgressLogAt(
  lastLoggedPercent: number | null,
  percent: number,
): number | null {
  if (!Number.isFinite(percent)) return null
  if (percent >= 100) return 100
  if (lastLoggedPercent === null) return percent
  if (percent - lastLoggedPercent >= UPDATER_PROGRESS_LOG_STEP) return percent
  return null
}

/** 错误对象转一行可读文本（electron-updater 的 error 事件带原生 Error） */
export function describeUpdaterError(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/**
 * 接好 autoUpdater：事件日志 + 启动延迟检查 + 手动检查 + 下载完成确认安装。
 *
 * 不抛网络错误：检查失败只记日志（离线 / 公司网络拦 GitHub 都不该影响壳启动）。
 */
export function setupAutoUpdater(host: UpdaterHost): UpdaterController {
  const log = host.log ?? ((message: string) => console.info(message))
  const schedule =
    host.schedule ??
    ((task: () => void, delayMs: number) => {
      const timer = setTimeout(task, delayMs)
      // 定时器不该拖住进程退出（Electron 主进程里 timer 会保持事件循环）
      timer.unref?.()
      return timer
    })

  if (!host.isPackaged) {
    const devMessage = '[desktop/updater] 未打包态不检查更新（仅打包后的安装版启用）'
    log(devMessage)
    return {
      enabled: false,
      checkForUpdates: async () => {
        log(devMessage)
      },
    }
  }

  const { autoUpdater, currentVersion } = host
  const cooldownMs = host.manualCheckCooldownMs ?? UPDATER_MANUAL_CHECK_COOLDOWN_MS

  // 自动下载 + 退出时自动安装：用户点了「稍后」的更新不应在下次启动时再问一遍。
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.logger = {
    info: (message?: unknown) => log(`[electron-updater] ${String(message ?? '')}`),
    warn: (message?: unknown) => log(`[electron-updater][warn] ${String(message ?? '')}`),
    error: (message?: unknown) => log(`[electron-updater][error] ${String(message ?? '')}`),
    debug: (message: string) => log(`[electron-updater][debug] ${message}`),
  }

  let checking = false
  let lastManualCheckAt = 0
  let lastLoggedPercent: number | null = null
  let notifiedVersion: string | null = null

  const check = async (source: '启动' | '手动'): Promise<void> => {
    if (checking) {
      log(`[desktop/updater] 已有一轮检查在进行，忽略这次${source}检查`)
      return
    }
    checking = true
    log(`[desktop/updater] 开始检查更新（${source}，当前 v${currentVersion}）`)
    try {
      await autoUpdater.checkForUpdates()
    } catch (error) {
      log(`[desktop/updater] 检查更新失败：${describeUpdaterError(error)}`)
    } finally {
      checking = false
    }
  }

  autoUpdater.on('checking-for-update', () => {
    log('[desktop/updater] 正在查询 GitHub Releases…')
  })
  autoUpdater.on('update-available', (info: UpdateInfoLike) => {
    lastLoggedPercent = null
    log(`[desktop/updater] 发现新版本 v${info.version}（当前 v${currentVersion}），开始下载`)
  })
  autoUpdater.on('update-not-available', () => {
    log(`[desktop/updater] 已是最新版本（v${currentVersion}）`)
  })
  autoUpdater.on('download-progress', (progress: UpdateProgressLike) => {
    const next = nextProgressLogAt(lastLoggedPercent, progress.percent)
    if (next === null) return
    lastLoggedPercent = next
    log(`[desktop/updater] 下载进度 ${formatDownloadProgress(progress)}`)
  })
  autoUpdater.on('update-downloaded', (event: UpdateDownloadedLike) => {
    // 同一版本只提示一次（electron-updater 在某些重试路径上会重复发事件）
    if (notifiedVersion === event.version) return
    notifiedVersion = event.version
    log(`[desktop/updater] 新版本 v${event.version} 已下载完成，等待用户确认重启`)

    void (async () => {
      let install = false
      try {
        install = await host.confirmInstall({
          version: event.version,
          currentVersion,
        })
      } catch (error) {
        log(`[desktop/updater] 确认重启的对话框失败：${describeUpdaterError(error)}`)
      }
      if (!install) {
        log('[desktop/updater] 用户选择稍后：退出应用时自动安装')
        return
      }
      log('[desktop/updater] 用户确认：退出并安装更新')
      try {
        autoUpdater.quitAndInstall()
      } catch (error) {
        log(`[desktop/updater] quitAndInstall 失败：${describeUpdaterError(error)}`)
      }
    })()
  })
  autoUpdater.on('error', (error: unknown) => {
    log(`[desktop/updater] 更新出错：${describeUpdaterError(error)}`)
  })

  schedule(() => {
    void check('启动')
  }, UPDATER_FIRST_CHECK_DELAY_MS)

  return {
    enabled: true,
    checkForUpdates: async () => {
      const now = Date.now()
      if (now - lastManualCheckAt < cooldownMs) {
        log('[desktop/updater] 刚检查过，稍后再试')
        return
      }
      lastManualCheckAt = now
      await check('手动')
    },
  }
}
