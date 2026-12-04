import vueConfig from '@walnut/eslint-config/vue'

// 与 apps/mobile-app 同口径：Vue 3 的浏览器侧预设（Taro 的 SFC 仍然是 Vue SFC）。
// 小程序没有 UnoCSS，显式关掉全局默认开的 unocss 规则。
export default vueConfig({
  unocss: false,
})
