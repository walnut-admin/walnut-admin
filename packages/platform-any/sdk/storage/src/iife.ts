/**
 * 单文件 IIFE 入口（tsdown → `dist/walnut-storage-sdk.iife.js`；obfuscate → 单行 `.min.js`）。
 *
 * 由 `tsdown.config.ts` 的 `globalName: 'WalnutStorageSDK'` 产出 `var WalnutStorageSDK = …`，
 * 这里再显式写一次 `globalThis.WalnutStorageSDK`：classic `<script>`、Node VM、无模块的
 * WebView 里都能拿到同一命名空间（不依赖 `window` / `self`）。
 * IIFE 已内联 `@walnut/crypto-sdk` 与 `@walnut/contract`，单文件即可运行。
 */
import * as sdk from './index'

const globalObject = globalThis as unknown as { WalnutStorageSDK?: typeof sdk }
globalObject.WalnutStorageSDK = sdk

export default sdk
