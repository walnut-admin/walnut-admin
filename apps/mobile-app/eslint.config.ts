import vueConfig from '@walnut/eslint-config/vue'

// 与 apps/admin 同口径：Vue 3 + Vite 的浏览器侧代码走 vue 预设。
// Android 原生工程（Capacitor 生成的 Gradle / Java）不归 ESLint，见 tsconfig 的 exclude。
export default vueConfig({
  // public/vendor/** = 随前端分发的第三方运行时文件（cap.js widget / WASM），逐字节原样
  ignores: ['public/vendor/**'],
  // 本 app 不引 UnoCSS（骨架只有手写 CSS）；全局 preset 默认开 unocss 规则，
  // 没有 uno.config.ts 时插件直接抛错，所以显式关掉。
  unocss: false,
})
