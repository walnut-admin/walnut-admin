import type { UserConfigExport } from '@tarojs/cli'

export default {
  // 开发构建不混淆压缩、保留可读产物，方便 automator / 开发者工具排查。
  logger: {
    quiet: false,
    stats: true,
  },
  mini: {},
} satisfies UserConfigExport<'webpack5'>
