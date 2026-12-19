/**
 * 兼容旧导入路径：纯 JS SHA-256 / HMAC-SHA256 已收口到 `@walnut/sign-sdk/hmac`。
 *
 * 原实现与 miniapp 的同名文件逐字重复（非安全上下文下的签名兜底）；SDK 抽离后这里只做
 * re-export，避免两份实现各自漂移。SDK 仍随包保留 RFC 4231 + Node `createHmac` 交叉验证。
 */
export { hmacSha256Hex, sha256Bytes, utf8Bytes } from '@walnut/sign-sdk/hmac'
