import vueConfig from '@walnut/eslint-config/vue'

/**
 * base 层关闭 UnoCSS 的 ESLint 规则（`unocss/order` / `order-attributify`）。
 *
 * 原因：这两条规则会在 lint 时从**被 lint 文件**向上找 `uno.config.ts`，而 base 没有自己的
 * Uno 配置 —— 它只是源码直消费的组件包，工具类由**宿主**的 UnoCSS（含 `hstack` 这类 shortcut）
 * 生成。强行在 base 放一份配置等于把宿主的主题/快捷方式抄进来，且 `order-attributify` 还会把
 * naive-ui 的无值 props（`circle` / `text` / `show-preview`）误判成 attributify 写法。
 *
 * 类名顺序的最终真源仍是宿主的 UnoCSS；base 只保证组件实现与依赖边界。
 */
export default vueConfig({ unocss: false })
