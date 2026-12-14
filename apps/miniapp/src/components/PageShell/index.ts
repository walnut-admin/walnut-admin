// 纪律 8 的公共面（导出）。页面应直接 import `index.vue`，**不要**改用本 barrel ——
// weapp-vite 需要直接 `.vue` 导入才能推断 slot 元数据，barrel 导入会丢 `vue-slots`
// （实测页面 WXML 无该属性），页面塞进组件的 slot 内容将无法渲染。
export { default } from './index.vue'
