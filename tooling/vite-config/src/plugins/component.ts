import type { ViteConfigPluginsOptions } from '../types.ts'
import Components from 'unplugin-vue-components/vite'

export function createComponentPlugin(options: ViteConfigPluginsOptions) {
  return Components({
    dirs: options.componentsDirs,

    extensions: ['vue', 'ts', 'tsx'],

    // allow auto import and register components used in markdown
    include: [
      /\.[tj]sx?$/, // .ts, .tsx, .js, .jsx
      /\.vue$/,
      /\.vue\?vue/, // .vue
      /\.md$/, // .md
    ],

    // 这份 dts 的**唯一产出者就是本插件**：调用方的 `pre*` 钩子只清理旧生成物，不再跑 stub 构建
    // 把它"种"出来。所以这里**不能**改成 `dts: false` —— 那样 `dev` / `build` 都不会再生成它
    // （实测：删掉文件后跑一次 pre 钩子，文件不会回来）。
    syncMode: 'append',
    dts: options.componentsDtsPath,

    // 显式打开 TSX 的全局声明块（`declare global { const NButton: ... }`）。
    // 插件的默认值是 `isPackageExists('@vitejs/plugin-vue-jsx')` —— 那是**从 cwd 的包清单里猜**，
    // 本包把插件依赖都装在自己名下之后就会猜成 false，生成的 dts 会**静默少一截**（实测：同一个
    dtsTsx: true,

    deep: false,

    // UI 库的 resolver 与调用方自有的前缀 resolver 都由调用方传入：本包不认识具体的 UI 库，
    // 也不扫任何 app 的组件目录
    resolvers: options.componentsResolvers,
  })
}
