/**
 * 浏览器 / 小程序 / 外部端的单文件 IIFE 入口（tsdown IIFE + 单行混淆）。
 *
 * 由 tsdown 的 `globalName: 'WalnutDeviceIdentitySDK'` 产出 `var WalnutDeviceIdentitySDK = …`，
 * 这里再显式挂到 `globalThis.WalnutDeviceIdentitySDK`：classic `<script>`、Node VM、无模块环境
 * 都能拿到同一命名空间（不依赖 `window` / `self`）。
 *
 * 只有这个命名空间会挂到全局；内部函数由混淆器改名。SDK 仍需宿主注入 crypto provider / store /
 * transport / RNG —— 不是开箱即用的 HTTP 客户端。
 */
import * as sdk from './index'

const globalObject = globalThis as unknown as { WalnutDeviceIdentitySDK?: typeof sdk }
globalObject.WalnutDeviceIdentitySDK = sdk

export default sdk
