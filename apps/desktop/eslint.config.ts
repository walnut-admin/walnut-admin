import baseConfig from '@walnut/eslint-config/base'

// 主进程 / preload / renderer 的兜底页脚本都是 TS（不认 Vue / UnoCSS），与 apps/e2e 同口径
// 走 base 预设。renderer 目前没有 `.vue`；长出 SFC 时再决定是否换 vue 预设。
export default baseConfig().append({
  // 唯一的 catalog 例外：electron-updater 必须是 `dependencies` 里的**真实 semver**。
  // 原因两层：① 运行时依赖（主进程要 require 它，electron-builder 才会把传递依赖收进 asar）；
  // ② electron-builder 26 会校验 dependencies["electron-updater"] 可解析为 >=4.0.0，
  //    `catalog:` 直接让打包失败（2026-12-03 实测）。版本真源在 package.json，
  //    pnpm-workspace.yaml 的 catalog 段有同样的说明。
  files: ['package.json'],
  rules: {
    'pnpm/json-enforce-catalog': ['error', { ignores: ['electron-updater'] }],
  },
})
