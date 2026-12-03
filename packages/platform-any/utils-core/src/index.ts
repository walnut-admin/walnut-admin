/**
 * `@walnut/utils` 的包入口。
 *
 * 本包的准入判据是**平台无关的纯函数**（D5，2026-12-01 拍板），分两类：
 *   ① **双端同源** —— 两端对同一批字节 / 同一棵树负责，各算各的必然漂移：
 *      `sign-raw`（请求签名原文构造）、`object-paths`（嵌套对象 ↔ 扁平 path）；
 *   ② **平台无关纯函数** —— 零平台专有 API，当前可能只有一端消费：
 *      `error-boundary`（事件处理器错误边界）、`list-filters`（query 表单值 → 显式 filters）、
 *      `nonce`（签名 nonce）。
 *
 * 前端专属、依赖浏览器 API 的工具仍在 `@walnut/client`（crypto 常量与 base64 转换器、regex、
 * SingletonPromise、存储增强层）—— 判据是「是否碰平台专有 API」，不是「有没有第二个消费方」。
 */
export { withErrorBoundary } from './error-boundary'

// 表格 / 选择器的界面态 → list 请求体（纯函数，不是前端专属）
export { buildWalnutListFilter, buildWalnutListFilters, toWalnutListParams } from './list-filters'

export { generateNonce } from './nonce'

export { objectToPaths, pathsToObject } from './object-paths'

export type { ObjectToPathsOptions, PathRecord } from './object-paths'

// 签名原文构造（双端逐字节同源）
export { buildSignRaw, splitPathAndQuery, stripApiPrefix } from './sign-raw'
export type { SignRawParts } from './sign-raw'
