import { describe, expect, it } from 'vitest'
import config from '../capacitor.config'

/**
 * F4 配置回归：`WalnutSecureStorage` 承载 session JWT / RT / signKey，而 Capacitor Android 在
 * `loggingBehavior=debug`（默认）时会把 `Bridge.callPluginMethod` 的 `methodData` 整串打到 logcat。
 * 因此本项目必须显式 `loggingBehavior: 'none'`（Android `CapConfig` 将 `none` 映射为
 * `loggingEnabled=false`，与构建类型无关）；且不得在 `android.loggingBehavior` 用覆盖值重新打开。
 */
describe('capacitor 配置 · F4 敏感存储参数不写 logcat', () => {
  it('顶层 loggingBehavior 恒为 none（debug / release 均关闭 Capacitor 原生日志）', () => {
    expect(config.loggingBehavior).toBe('none')
  })

  it('android 段不覆盖为 debug / production（避免覆盖顶层 none）', () => {
    expect(config.android?.loggingBehavior).toBeUndefined()
    expect(config.android?.loggingBehavior).not.toBe('debug')
    expect(config.android?.loggingBehavior).not.toBe('production')
  })
})
