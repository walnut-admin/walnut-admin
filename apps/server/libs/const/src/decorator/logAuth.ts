// C5：登录认证类型值集已上收 `@walnut/contract/audit`（跨端展示 / 字典 seed 同源）；
// 本文件保留 server-only 的装饰器元数据键（Symbol 不跨端，前后端无法共享运行期 Symbol 实例）。

export {
  type IWalnutAdminConstDecoratorLogAuthType,
  WalnutAdminConstDecoratorLogAuthType,
} from '@walnut/contract/audit'

/**
 * 认证日志装饰器的元数据键（libs 解耦批 7 从 app 的 `log.auth.decorator` 移来）。
 *
 * 写方（`@walnut-server/guards` 的 log.auth decorator / auth 的 otp decorator）与
 * 读方（libs/system 的 `SysLogAuthSharedService.getAuthLogTypeFromMetadata`）必须拿
 * 同一个 Symbol —— 键留在更低的 libs/const；guards barrel re-export 本符号，
 * 既有 import 面不变。
 */
export const WalnutAdminConstDecoratorLogAuthMetadataKey = Symbol(
  'WALNUT_ADMIN_CONST_DECORATOR_METADATA_KEY_LOG_AUTH',
)
