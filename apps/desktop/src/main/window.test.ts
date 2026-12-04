import { describe, expect, it } from 'vitest'
import {
  createMainWindowOptions,
  DESKTOP_SESSION_PARTITION,
  WINDOW_HEIGHT,
  WINDOW_TITLE,
  WINDOW_WIDTH,
} from './window'

describe('createMainWindowOptions', () => {
  it('固定主窗口尺寸与标题', () => {
    const options = createMainWindowOptions('/tmp/preload.js')
    expect(options.width).toBe(WINDOW_WIDTH)
    expect(options.height).toBe(WINDOW_HEIGHT)
    expect(options.title).toBe(WINDOW_TITLE)
  })

  it('保持 Electron 安全默认态（contextIsolation / sandbox 开，nodeIntegration 关）', () => {
    const options = createMainWindowOptions('/tmp/preload.js')
    expect(options.webPreferences?.preload).toBe('/tmp/preload.js')
    expect(options.webPreferences?.contextIsolation).toBe(true)
    expect(options.webPreferences?.sandbox).toBe(true)
    expect(options.webPreferences?.nodeIntegration).toBe(false)
  })

  it('站点跑在独立的持久分区里（cookie / storage 与壳层隔离且重启保留）', () => {
    const options = createMainWindowOptions('/tmp/preload.js')
    expect(options.webPreferences?.partition).toBe(DESKTOP_SESSION_PARTITION)
    expect(DESKTOP_SESSION_PARTITION.startsWith('persist:')).toBe(true)
  })
})
