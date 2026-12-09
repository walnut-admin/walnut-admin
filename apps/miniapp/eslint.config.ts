import vueConfig from '@walnut/eslint-config/vue'
import { miniProgramRuntimeRecommended, wevuCompatibilityRecommended } from '@weapp-vite/eslint'

// SFC 由 weapp-vite / wevu 编译；小程序用 Tailwind 4（Batch 3），没有 UnoCSS。
// 在仓库 Vue 预设之后追加 @weapp-vite/eslint 的两段 recommended：
//   · wevuCompatibilityRecommended：禁止 wevu 不支持的 Vue / vue-router API 与模板能力；
//   · miniProgramRuntimeRecommended：限制 DOM / Node 全局与超出小程序兼容基线的内建。
// 两段都只带自己的插件与规则，不涉及格式面（格式仍归 oxfmt）。
export default vueConfig({
  unocss: false,
})
  .append([wevuCompatibilityRecommended])
  .append([miniProgramRuntimeRecommended])
