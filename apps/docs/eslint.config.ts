import vueConfig from '@walnut/eslint-config/vue'

export default vueConfig({
  ignores: ['**/node_modules/**', '**/dist/**', '.vitepress/cache/**', '.vitepress/dist/**'],
  // 规则要写在各自插件的 `overrides` 里：`OptionsConfig` 没有顶层 `rules`（顶层写会 TS2353）；
  // 按插件写是官方签名，`--print-config` 核过两条都是 severity 1。
  vue: { overrides: { 'vue/no-unused-refs': 'warn' } },
  imports: { overrides: { 'import/newline-after-import': 'warn' } },
})
