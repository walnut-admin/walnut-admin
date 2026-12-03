import { defineWalnutVitestConfig } from '@walnut/vitest-config'

// 只收 co-located 的纯函数单测（主进程窗口参数等）；不需要浏览器 / Electron 运行时。
export default defineWalnutVitestConfig()
