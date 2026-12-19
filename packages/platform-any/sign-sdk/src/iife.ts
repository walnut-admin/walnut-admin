/**
 * 浏览器 / 外部端 / 小程序的单文件入口（tsdown IIFE + 单行混淆）。
 *
 * 由 `tsdown.config.ts` 的 `globalName: 'WalnutSignSdk'` 产出 `var WalnutSignSdk = …`，
 * 这里再显式写一次 `globalThis.WalnutSignSdk`：classic `<script>`、Node VM、无模块的
 * 小程序 / WebView 里都能拿到同一命名空间（不依赖 `window` / `self`）。
 *
 * 全局只挂一个命名空间，不污染其他全局；内部函数默认不导出（由混淆器改名）。
 */
import * as sdk from './index'

const globalObject = globalThis as unknown as { WalnutSignSdk?: typeof sdk }
globalObject.WalnutSignSdk = sdk

export default sdk
