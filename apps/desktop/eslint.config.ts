import baseConfig from '@walnut/eslint-config/base'

// 主进程 / preload 是 Node TS（不认 Vue / UnoCSS），与 apps/e2e 同口径走 base 预设。
// renderer 本批只有 index.html（无被 lint 的脚本），后续长出 TS / SFC 时再决定是否换 vue 预设。
export default baseConfig()
