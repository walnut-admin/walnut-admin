/**
 * 主进程 ↔ preload 的 IPC 通道名。
 *
 * preload 是对站点可见的**对外契约**（起要版本化），通道名只在这里定义一份：
 * 主进程注册 handler、preload 调用 invoke，两边都从这里取。
 */
export const IPC_GET_VERSION = 'desktop:get-version'
export const IPC_GET_ENVIRONMENT = 'desktop:get-environment'
export const IPC_NOTIFY = 'desktop:notify'

/** preload → 主进程：renderer 已订阅深链事件，可以投递排队项（renderer ready 握手）。 */
export const IPC_DEEP_LINK_READY = 'desktop:deep-link-ready'

/** 主进程 → renderer：一条已解析、已脱敏的深链事件（payload 见 `DesktopDeepLink`）。 */
export const IPC_DEEP_LINK_EVENT = 'desktop:deep-link'
