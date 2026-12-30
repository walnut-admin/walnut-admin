/**
 * browser project 的全局样式环境（仅 Chromium 用例加载）。
 *
 * 与生产构建后的有效样式顺序一致：reset → UnoCSS 产物 → 应用全局样式。
 * 这样组件测试里的 Tailwind/UnoCSS 原子类、CSS 变量与全局类才和真实页面一致。
 */
import '@unocss/reset/tailwind-compat.css'
import 'virtual:uno.css'
import '@/assets/styles/main.css'
