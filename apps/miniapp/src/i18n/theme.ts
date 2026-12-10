import { computed, ref } from 'wevu'

/**
 * 小程序端主题偏好（亮 / 暗 / 跟随系统）。
 *
 * 机制与并行 Agent 的主题基础对齐（`src/app.css` 的 `--app-*` + `src/theme.json` +
 * Wot UI 的 `wot-theme-*` 变量）：
 *   · **页面内容**靠给页面根节点加 `.wot-theme-light` / `.wot-theme-dark` —— Wot UI 的
 *     `styles/theme/index.scss` 已把两套 `--wot-*` 变量定义在这两个类上，本端只需在
 *     类上再补 `--app-*`（见 `app.vue` 的全局样式），变量会沿组件树继承到所有 `wd-*`；
 *   · **导航栏 / 页面背景 / tabBar** 没有 class 可挂，走 `wx.setNavigationBarColor` /
 *     `wx.setBackgroundColor` / `wx.setTabBarStyle` 三个运行期 API。
 *
 * 偏好存 `wx.setStorageSync`（本端本地偏好，进不了服务端 preference）；启动时恢复。
 * 默认 `system`：没选过时跟随微信深色模式，选过之后以用户选择为准。
 */

export type ThemeMode = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'

export const THEME_STORAGE_KEY = 'WALNUT_MINI_THEME'

const mode = ref<ThemeMode>('system')
const theme = ref<ResolvedTheme>('light')

function readStorageString(key: string): string {
  try {
    const value: unknown = wx.getStorageSync(key)
    return typeof value === 'string' ? value : ''
  } catch {
    return ''
  }
}

function writeStorage(key: string, value: string): void {
  try {
    wx.setStorageSync(key, value)
  } catch {
    // 存储失败只影响下次启动的恢复，不阻塞本次切换。
  }
}

function isThemeMode(value: string): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system'
}

/** 读微信的当前系统主题；`darkmode: true` 时才有值，取不到按亮色。 */
function readSystemTheme(): ResolvedTheme {
  try {
    const info = wx.getAppBaseInfo()
    return info.theme === 'dark' ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

export function resolveTheme(modeValue: ThemeMode): ResolvedTheme {
  return modeValue === 'system' ? readSystemTheme() : modeValue
}

/** 页面根节点要加的 class（Wot UI 变量 + `--app-*` 共用这一对类名）。 */
export function themeClassName(themeValue: ResolvedTheme): string {
  return themeValue === 'dark' ? 'wot-theme-dark' : 'wot-theme-light'
}

/** 当前已解析主题的 class（custom-tab-bar 这类页面外组件同步用）。 */
export function getThemeClassName(): string {
  return themeClassName(theme.value)
}

function applyChrome(next: ResolvedTheme): void {
  const isDark = next === 'dark'

  try {
    wx.setNavigationBarColor({
      frontColor: isDark ? '#ffffff' : '#000000',
      backgroundColor: isDark ? '#0f172a' : '#f8fafc',
      animation: { duration: 0, timingFunc: 'linear' },
    })
  } catch {
    // 开发者工具 / 低版本基础库可能不支持；页面内容仍按 class 切换。
  }

  try {
    wx.setBackgroundColor({
      backgroundColor: isDark ? '#0f172a' : '#f1f5f9',
      backgroundColorTop: isDark ? '#0f172a' : '#f1f5f9',
      backgroundColorBottom: isDark ? '#0f172a' : '#f1f5f9',
    })
  } catch {
    // 同上。
  }

  try {
    wx.setTabBarStyle({
      color: isDark ? '#94a3b8' : '#64748b',
      selectedColor: isDark ? '#60a5fa' : '#1c64fd',
      backgroundColor: isDark ? '#0f172a' : '#ffffff',
      borderStyle: isDark ? 'black' : 'white',
    })
  } catch {
    // 非 tab 页 / tabBar 未创建时调用会失败；忽略即可。
  }
}

/** 应用一个已解析的主题（供启动恢复与切换共用）。 */
export function applyTheme(next: ResolvedTheme): void {
  theme.value = next
  applyChrome(next)
}

/** 启动恢复（幂等）：读偏好 → 解析 → 应用到页面 chrome。 */
export function initTheme(): void {
  const stored = readStorageString(THEME_STORAGE_KEY)
  mode.value = isThemeMode(stored) ? stored : 'system'
  applyTheme(resolveTheme(mode.value))
}

/** 设置明确主题（亮 / 暗 / 跟随系统）并持久化。 */
export function setTheme(nextMode: ThemeMode): void {
  mode.value = nextMode
  writeStorage(THEME_STORAGE_KEY, nextMode)
  applyTheme(resolveTheme(nextMode))
}

/** 在亮 / 暗之间切换（开关交互用；切过一次后不再跟随系统）。 */
export function toggleTheme(): void {
  setTheme(theme.value === 'dark' ? 'light' : 'dark')
}

/** 系统主题变化（app.vue 的 onThemeChange 调）：仅 `system` 模式跟随。 */
export function handleSystemThemeChange(systemTheme: 'light' | 'dark'): void {
  if (mode.value !== 'system') return
  applyTheme(systemTheme)
}

/** 页面消费面。 */
export function useTheme() {
  return {
    mode,
    theme,
    isDark: computed(() => theme.value === 'dark'),
    themeClass: computed(() => themeClassName(theme.value)),
    setTheme,
    toggleTheme,
  }
}
