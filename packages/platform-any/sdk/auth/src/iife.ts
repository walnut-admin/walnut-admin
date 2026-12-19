/**
 * 单文件 IIFE 入口（tsdown → `dist/walnut-auth-sdk.iife.js`；obfuscate → 单行 `.min.js`）。
 *
 * 由 `tsdown.config.ts` 的 `globalName: 'WalnutAuthSDK'` 产出 `var WalnutAuthSDK = …`，
 * 这里再显式写一次 `globalThis.WalnutAuthSDK`：classic `<script>`、Node VM、无模块的
 * WebView 里都能拿到同一命名空间（不依赖 `window` / `self`）。
 * 全局只挂一个命名空间；内部函数默认不导出（由混淆器改名）。
 */
import * as sdk from './index'

const globalObject = globalThis as unknown as { WalnutAuthSDK?: typeof sdk }
globalObject.WalnutAuthSDK = sdk

export default sdk
