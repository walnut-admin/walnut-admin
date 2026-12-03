import type { HttpRequestFn } from './http-client'
import Taro from '@tarojs/taro'
import { createTaroHttpClient } from './http-client'

/**
 * 开发期后端地址：本机 NestJS。`pnpm dev` 默认起在 **3000**，这里是 **3300**（与 desktop 的
 * `test:smoke` 同口径）；本地联调要么用 `APP_PORT=3300 pnpm dev` 起后端，要么改这一行 /
 * 后续接构建期 env。
 *
 * `project.config.json` 里 `setting.urlCheck: false` **只允许开发期**这么用：
 *   - 微信开发者工具默认要求 https + 后台配置过的合法域名；
 *   - 真机预览 / 体验版 / 线上版必须把这里换成已在微信公众平台「服务器域名」里登记的
 *     合法域名（https），并把 urlCheck 改回 true。
 */
export const MINIAPP_API_BASE_URL = 'http://127.0.0.1:3300/w/v1'

/**
 * 唯一接触 Taro 运行时的位置：把 `Taro.request` 适配成纯逻辑层认识的函数形状。
 * `http-client.ts` 因此可以在 Node / vitest 里直接测，不需要微信全局。
 */
const taroRequest: HttpRequestFn = (options) =>
  Taro.request({
    url: options.url,
    method: options.method,
    data: options.data,
    header: options.header,
  })

/** 页面 / API 模块的唯一入口；换传输实现（如 H5 fallback）只改这一行。 */
export const httpClient = createTaroHttpClient({
  baseURL: MINIAPP_API_BASE_URL,
  request: taroRequest,
})
