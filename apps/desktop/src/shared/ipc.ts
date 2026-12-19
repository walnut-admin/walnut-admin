/**
 * 主进程 ↔ preload 的 IPC 通道名。
 *
 * preload 是对站点可见的**对外契约**（起要版本化），通道名只在这里定义一份：
 * 主进程注册 handler、preload 调用 invoke，两边都从这里取。
 */
export const IPC_GET_VERSION = 'desktop:get-version'
export const IPC_GET_ENVIRONMENT = 'desktop:get-environment'
export const IPC_GET_LOOPBACK_STATUS = 'desktop:get-loopback-status'
export const IPC_NOTIFY = 'desktop:notify'

/** preload → 主进程：renderer 已订阅深链事件，可以投递排队项（renderer ready 握手）。 */
export const IPC_DEEP_LINK_READY = 'desktop:deep-link-ready'

/** 主进程 → renderer：一条已解析、已脱敏的深链事件（payload 见 `DesktopDeepLink`）。 */
export const IPC_DEEP_LINK_EVENT = 'desktop:deep-link'

/** preload → 主进程：renderer 已订阅设备登录事件（设备确认链路的 ready 握手）。 */
export const IPC_DEVICE_INTENT_READY = 'desktop:device-intent-ready'

/** 主进程 → renderer：一条待确认的设备登录 intent（只有公开值，见 `DesktopDeviceIntentEvent`）。 */
export const IPC_DEVICE_INTENT_EVENT = 'desktop:device-intent'

/** renderer → 主进程：请求弹原生确认框并签名；只读 `intentId + decision`。 */
export const IPC_DEVICE_CONFIRM = 'desktop:device-confirm'

/** renderer → 主进程：壳内会话已完成 attach（触发刷新匿名摘要；不含账号）。 */
export const IPC_DEVICE_ATTACHED = 'desktop:device-attached'

/** renderer → 主进程：读取设备公钥 / 注册状态（壳内注册用；无私钥）。 */
export const IPC_DEVICE_KEY_INFO = 'desktop:device-key-info'
