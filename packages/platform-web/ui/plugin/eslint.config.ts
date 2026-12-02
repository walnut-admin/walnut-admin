import vueConfig from '@walnut/eslint-config/vue'

/**
 * plugin 层关闭 UnoCSS 的 ESLint 规则（`unocss/order` / `order-attributify`），与 base / composite / motion 同判据。
 *
 * 原因：这两条规则会在 lint 时从**被 lint 文件**向上找 `uno.config.ts`，而 plugin 没有自己的
 * Uno 配置 —— 它只是源码直消费的组件包，工具类由**宿主**的 UnoCSS（含 `hstack` / `vstack` 这类
 * shortcut）生成。强行在包内放一份配置等于把宿主的主题/快捷方式抄进来，且 `order-attributify`
 * 还会把 naive-ui 的无值 props（`circle` / `text` / `vertical`）误判成 attributify 写法。
 *
 * 类名顺序的最终真源仍是宿主的 UnoCSS；plugin 只保证组件实现与依赖边界。
 */
export default vueConfig({ unocss: false })
