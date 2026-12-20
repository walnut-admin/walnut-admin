/**
 * 浏览器 / 外部端 / 小程序的单文件入口（tsdown IIFE + 单行混淆）。
 * 显式挂 `globalThis.WalnutSignSdk`：classic `<script>` / Node VM / 无模块的小程序 / WebView 通用。
 * 命名空间 = protocol（v2 canonical / v3 / v3-pre / PoP / nonce / UA）+ request（v2 请求签）
 * + response（kResp / resp-v2 raw / envelope / HMAC 比对）；不含 v1 / native / exportKey / HMAC 原语。
 * 全局只挂一个命名空间；内部函数默认不导出（由混淆器改名）。
 */
import * as protocol from './protocol'
import * as request from './request'
import * as response from './response'

const sdk = { ...protocol, ...request, ...response }

const globalObject = globalThis as unknown as { WalnutSignSdk?: typeof sdk }
globalObject.WalnutSignSdk = sdk

export default sdk
