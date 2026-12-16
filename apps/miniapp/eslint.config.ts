import vueConfig from '@walnut/eslint-config/vue'
import { miniProgramRuntimeRecommended, wevuCompatibilityRecommended } from '@weapp-vite/eslint'

// SFC 由 weapp-vite / wevu 编译；小程序用 Tailwind 4，没有 UnoCSS。
// 在仓库 Vue 预设之后追加 @weapp-vite/eslint 的两段 recommended：
//   · wevuCompatibilityRecommended：禁止 wevu 不支持的 Vue / vue-router API 与模板能力；
export default vueConfig({
  unocss: false,
  // 生成物：extract:wasm 从上游 OPAQUE 包确定性改写而来，不参与手写规则。
  ignores: ['src/wasm/opaque_bg_glue.ts'],
})
  .append([wevuCompatibilityRecommended])
  .append([miniProgramRuntimeRecommended])
