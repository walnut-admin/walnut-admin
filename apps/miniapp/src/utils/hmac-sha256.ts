/**
 * 兼容旧导入路径：纯 JS SHA-256 / HMAC-SHA256 已收口到 `@walnut/sign-sdk/hmac`。
 *
 * 小程序侧 `aes-gcm` / `sha1` / `storage-crypto` / `cap_wasm_glue` 等既有 `./hmac-sha256`
 * 导入保持不变；实现与 RFC 4231 / Node `createHmac` 交叉验证随 SDK 单测维护。
 */
export { hmacSha256Hex, sha256Bytes, utf8Bytes } from '@walnut/sign-sdk/hmac'
