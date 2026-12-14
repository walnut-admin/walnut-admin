/**
 * 语言偏好的本地存储键（无依赖模块）。
 *
 * 单独成文件是为了避免 `@/http/axios-client`（每笔请求读 Accept-Language）import
 * `@/i18n` 时形成 `axios-client → i18n → api/locale → axios-client` 的循环。
 */

export const LOCALE_STORAGE_KEY = 'WALNUT_MINI_LOCALE'
