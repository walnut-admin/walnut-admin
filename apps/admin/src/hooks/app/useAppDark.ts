import { useDarkMode } from '@walnut/client/hooks/web/useDarkMode'
import { AppConstPersistKey } from '@/const/persistent'

// 模块顶层创建共享单例（useDarkMode 内部是 createSharedComposable）：
// App 层 watcher 与其余消费文件共享同一个原始 WritableComputedRef。
// 红线：不要在这里再包 ref/watch —— 会改变 naive getTheme 的依赖图。
export const { isDark, toggleDark } = useDarkMode({
  storageKey: AppConstPersistKey.DARK_MODE,
  valueDark: 'dark',
  valueLight: 'light',
})
