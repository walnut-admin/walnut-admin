/**
 * 主进程 ↔ preload 的 IPC 通道名。
 *
 * preload 是对站点可见的**对外契约**（P2 起要版本化），通道名只在这里定义一份：
 * 主进程注册 handler、preload 调用 invoke，两边都从这里取。
 */
export const IPC_GET_VERSION = 'desktop:get-version'
export const IPC_GET_ENVIRONMENT = 'desktop:get-environment'
export const IPC_NOTIFY = 'desktop:notify'
