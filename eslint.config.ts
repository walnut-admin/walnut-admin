import baseConfig from '@walnut/eslint-config/base'

// 根级只有「由工具加载的配置」：`*.ts` / `*.json` / `*.yaml`，没有 `.vue` —— 因此用 base 预设
// 而不是 vue 预设（后者只多出 vue / unocss 插件，对根级文件是空转）。
//
export default baseConfig()
