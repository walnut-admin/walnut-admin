/**
 * 单文件 IIFE 入口（tsdown → `dist/walnut-crypto-sdk.iife.js`；obfuscate → 单行 `.min.js`）。
 *
 * 由 `tsdown.config.ts` 的 `globalName: 'WalnutCryptoSDK'` 产出 `var WalnutCryptoSDK = …`，
 * 这里再显式写一次 `globalThis.WalnutCryptoSDK`：classic `<script>`、Node VM、无模块的
 * WebView 里都能拿到同一命名空间（不依赖宿主全局别名）。
 * 全局只挂一个命名空间；内部函数默认不导出（由混淆器改名）。
 */
import * as sdk from './index'

const globalObject = globalThis as unknown as { WalnutCryptoSDK?: typeof sdk }
globalObject.WalnutCryptoSDK = sdk

export default sdk
