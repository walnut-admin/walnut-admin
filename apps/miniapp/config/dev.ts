import type { UserConfigExport } from '@tarojs/cli'

export default {
  // 打开完整构建日志（quiet: false / stats: true），方便 automator 与开发者工具排查；
  // 产物可读性由 Taro 的 development 模式决定，这两项只控制日志输出。
  logger: {
    quiet: false,
    stats: true,
  },
  mini: {},
} satisfies UserConfigExport<'webpack5'>
