/**
 * App Key Module Constants
 * （C5：status 值集上收 `@walnut/contract/domain`，本文件退化为 re-export 壳）
 *
 * AppKeyTypeConst 的 wire 值集已上收 @walnut/contract/crypto-wire（rsa lib 不能反向
 * import app-domain，且前端也按 URL 传同一组值）。
 */

export { AppKeyTypeConst, type AppKeyTypeConstType } from '@walnut/contract/crypto-wire'

export { AppKeyStatusConst, type AppKeyStatusConstType } from '@walnut/contract/domain'
