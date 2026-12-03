import type { AutoUpdaterPort, UpdaterEventName } from './updater'
import { describe, expect, it } from 'vitest'
import {
  formatDownloadProgress,
  formatMegabytes,
  nextProgressLogAt,
  setupAutoUpdater,
  UPDATER_FIRST_CHECK_DELAY_MS,
} from './updater'

/**
 * 只测**纯逻辑与接线决策**：未打包不联网、首次检查延迟、下载完成后按确认结果
 * quitAndInstall。真实 GitHub 下载 / NSIS 重启只能由首次真实 tag 验证（见计划 §5）。
 */
class FakeAutoUpdater implements AutoUpdaterPort {
  autoDownload = false
  autoInstallOnAppQuit = false
  logger: unknown = null
  checkCalls = 0
  checkError: unknown = null
  quitCalls = 0

  private readonly listeners = new Map<string, ((...args: any[]) => void)[]>()

  on(event: UpdaterEventName, listener: (...args: any[]) => void): this {
    const list = this.listeners.get(event) ?? []
    list.push(listener)
    this.listeners.set(event, list)
    return this
  }

  emit(event: UpdaterEventName, ...args: any[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args)
  }

  async checkForUpdates(): Promise<unknown> {
    this.checkCalls++
    if (this.checkError !== null) throw this.checkError
    return null
  }

  quitAndInstall(): void {
    this.quitCalls++
  }
}

function createHarness(confirm: () => Promise<boolean>) {
  const autoUpdater = new FakeAutoUpdater()
  const logs: string[] = []
  const timers: { task: () => void; delayMs: number }[] = []
  const controller = setupAutoUpdater({
    isPackaged: true,
    currentVersion: '0.1.24',
    autoUpdater,
    confirmInstall: confirm,
    log: (message) => logs.push(message),
    schedule: (task, delayMs) => {
      timers.push({ task, delayMs })
      return undefined
    },
    manualCheckCooldownMs: 0,
  })
  return { autoUpdater, controller, logs, timers }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('未打包态', () => {
  it('不创建 updater、不排定时器、检查只记日志（零网络）', async () => {
    const logs: string[] = []
    let scheduled = 0
    const controller = setupAutoUpdater({
      isPackaged: false,
      currentVersion: '0.1.24',
      log: (message) => logs.push(message),
      schedule: () => {
        scheduled++
      },
    })

    expect(controller.enabled).toBe(false)
    expect(scheduled).toBe(0)
    await controller.checkForUpdates()
    expect(logs.some((line) => line.includes('未打包态不检查更新'))).toBe(true)
  })
})

describe('打包态接线', () => {
  it('排一次启动延迟检查，延迟到点后调用 checkForUpdates', async () => {
    const { autoUpdater, timers } = createHarness(async () => false)

    expect(timers).toHaveLength(1)
    expect(timers[0]!.delayMs).toBe(UPDATER_FIRST_CHECK_DELAY_MS)
    expect(autoUpdater.checkCalls).toBe(0)

    timers[0]!.task()
    await flush()
    expect(autoUpdater.checkCalls).toBe(1)
  })

  it('开启自动下载与退出时自动安装，并接管 electron-updater 的 logger', () => {
    const { autoUpdater } = createHarness(async () => false)
    expect(autoUpdater.autoDownload).toBe(true)
    expect(autoUpdater.autoInstallOnAppQuit).toBe(true)
    expect(autoUpdater.logger).not.toBeNull()
  })

  it('检查失败只记日志，不向外抛（离线 / 被网络策略拦截不影响壳）', async () => {
    const { autoUpdater, logs, controller } = createHarness(async () => false)
    autoUpdater.checkError = new Error('getaddrinfo ENOTFOUND api.github.com')

    await expect(controller.checkForUpdates()).resolves.toBeUndefined()
    expect(logs.some((line) => line.includes('检查更新失败') && line.includes('ENOTFOUND'))).toBe(
      true,
    )
  })

  it('手动检查有冷却：连续点击只发起一次', async () => {
    const autoUpdater = new FakeAutoUpdater()
    const controller = setupAutoUpdater({
      isPackaged: true,
      currentVersion: '0.1.24',
      autoUpdater,
      confirmInstall: async () => false,
      log: () => {},
      schedule: () => undefined,
      manualCheckCooldownMs: 60_000,
    })

    await controller.checkForUpdates()
    await controller.checkForUpdates()
    expect(autoUpdater.checkCalls).toBe(1)
  })

  it('下载完成后用户确认 → quitAndInstall；同一版本重复事件只问一次', async () => {
    let confirmed = 0
    const { autoUpdater } = createHarness(async () => {
      confirmed++
      return true
    })

    autoUpdater.emit('update-downloaded', { version: '0.1.25' })
    await flush()
    autoUpdater.emit('update-downloaded', { version: '0.1.25' })
    await flush()

    expect(confirmed).toBe(1)
    expect(autoUpdater.quitCalls).toBe(1)
  })

  it('下载完成后用户选稍后 → 不调用 quitAndInstall', async () => {
    const { autoUpdater, logs } = createHarness(async () => false)

    autoUpdater.emit('update-downloaded', { version: '0.1.25' })
    await flush()

    expect(autoUpdater.quitCalls).toBe(0)
    expect(logs.some((line) => line.includes('用户选择稍后'))).toBe(true)
  })
})

describe('进度日志', () => {
  it('首次与每跨 10% 打一次，100% 必打', () => {
    expect(nextProgressLogAt(null, 3)).toBe(3)
    expect(nextProgressLogAt(3, 8)).toBeNull()
    expect(nextProgressLogAt(3, 13)).toBe(13)
    expect(nextProgressLogAt(95, 99)).toBeNull()
    expect(nextProgressLogAt(95, 100)).toBe(100)
    expect(nextProgressLogAt(100, 100)).toBe(100)
  })

  it('格式化出百分比 / 已下载 / 总量 / 速率', () => {
    expect(formatMegabytes(1024 * 1024 * 12.34)).toBe('12.3 MB')
    expect(
      formatDownloadProgress({
        percent: 42.73,
        transferred: 53.5 * 1024 * 1024,
        total: 125.3 * 1024 * 1024,
        bytesPerSecond: 2.1 * 1024 * 1024,
      }),
    ).toBe('42.7%（53.5 MB / 125.3 MB，2.1 MB/s）')
  })
})
