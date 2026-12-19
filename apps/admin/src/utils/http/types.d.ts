import '@walnut/http/types'

export {}

/**
 * 统一响应壳的非成功分支抛出的错误形态。
 *
 * 响应拦截器在过去只抛 `Error('[code] msg')` —— 业务码与 `meta` 全被丢掉，调用方
 * （锁屏退避倒计时是新消费方）只能去正则解析 message。这里把 `code / msg / meta`
 * 原样挂回 Error，调用方不必再猜。
 */
export interface IAppResponseError extends Error {
  code?: number
  msg?: string
  meta?: Record<string, unknown>
}

declare module 'axios' {
  // 机制字段（`_carryToken` / `_cache` / `_throttle` / `_autoEncryptRequestData` 等）由
  // `@walnut/http/types` 的模块增强提供（上面的 import 保证它进入 admin 的 TS program）。
  // 这里只声明 **admin 拦截器自愈** 专用的重放标记 —— 它们属于应用策略，不属于包机制。
  // P 只用于「参数名与 axios 逐字一致」的声明合并，接口体里不需要引用它。
  // eslint-disable-next-line unused-imports/no-unused-vars
  interface AxiosRequestConfig<D = any, P = any> {
    /** 40605 自愈（initial + 重放）只做一次的标记，防死循环 */
    _deviceResetRetried?: boolean
    /** 40117 无感刷新（refresh + 重放）只做一次的标记，防 40117 → 空 token → 重放的死循环 */
    _capRefreshRetried?: boolean
    /** E2：40119 二次验证（弹窗 + 重放）只做一次的标记，防「验证过了但仍 40119」无限弹窗 */
    _sensitiveVerifyRetried?: boolean
    /** 40109 自愈（signout 撤 RT + 清本地）只做一次的标记，防 signout 也返回 40109 时递归 */
    _duplicateAuthRetried?: boolean
    /**
     * 40011 / 40012 加解密材料自愈（40011：清/重取 RSA 公钥 + 恢复明文重新加密；40012：重发公钥）
     * 合计只做一次（与 `@walnut/request` 的 `RetryKind:'crypto'` 预算同口径）。旧拦截器回滚路径用。
     */
    _cryptoRetried?: boolean
    /**
     * 40101 AT 过期 / 40120 授权版本落后：刷新 + 重放只做一次（与 miniapp `__authRetried` 同口径）。
     * 第二次仍失败必须走终态 reject，不能无限刷新重放。
     */
    _refreshTokenRetried?: boolean
    /**
     * 40112 签名无效 / 40113 签名过期：重建签名 + 重放只做一次（与 miniapp `__signRetried`
     * 同口径）。40112 会先清旧 signKey 再重取，40113 只需重放让请求拦截器用新时间戳重签。
     */
    _signRetried?: boolean
  }
}
