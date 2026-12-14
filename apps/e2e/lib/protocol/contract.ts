/**
 * `@walnut/contract` 的运行期桥。
 *
 * 为什么不能直接 `import { ... } from '@walnut/contract'`：该包的 `exports.import` 指向
 * **源码**（`./src/index.ts`，仓库里是「源码直消费」），而源码内部是**无扩展名的相对导入**
 * （`./cookie`）—— Node 原生 ESM 不做扩展名推断，直接 import 会在解析阶段
 * `ERR_MODULE_NOT_FOUND`。这与 `lib/protocol/sign-raw.ts` 是同一类问题，解法也相同：
 * 走 `createRequire` 消费该包的 `require` 条件（`dist/index.cjs`）。
 *
 */
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)

type ContractModule = typeof import('@walnut/contract')

function load(): ContractModule {
  try {
    return require('@walnut/contract') as ContractModule
  } catch (error) {
    const pkgDir = resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../../../../packages/platform-any/contract',
    )
    const distHint = existsSync(resolve(pkgDir, 'dist/index.cjs'))
      ? '（dist 存在但解析失败，检查 node_modules 链接）'
      : '（dist 不存在 —— 先跑 `pnpm --filter @walnut/contract build`）'
    throw new Error(
      `[e2e] 加载 @walnut/contract 的 CJS 产物失败${distHint}：${(error as Error).message}`,
    )
  }
}

const mod = load()

// 来源：packages/platform-any/contract/src/cookie.ts —— cookie 基名（stage 形态无前缀）
export const WalnutAdminConstCookieKeys = mod.WalnutAdminConstCookieKeys
// 来源：packages/platform-any/contract/src/audit.ts —— 操作日志类型（DB 审计行断言用）
export const WalnutAdminConstDecoratorLogOperateType = mod.WalnutAdminConstDecoratorLogOperateType
// 来源：packages/platform-any/contract/src/http.ts —— 请求头名（显式带 Authorization 的用例）
export const RequestHeaders = mod.RequestHeaders
// 来源：packages/platform-any/contract/src/data-scope.ts —— 角色数据权限档位
export const DataScope = mod.DataScope
// 来源：packages/platform-any/contract/src/menu.ts —— 菜单类型（catalog / menu / element）
export const MenuType = mod.MenuType
// 来源：packages/platform-any/contract/src/menu.ts —— 菜单内外链类型（ternal）
export const MenuTernal = mod.MenuTernal
// 来源：packages/platform-any/contract/src/identity.ts —— 身份类型 / 用途（路径参数）
export const WalnutAdminConstSysUserIdentityType = mod.WalnutAdminConstSysUserIdentityType
export const WalnutAdminConstSysUserIdentityPurpose = mod.WalnutAdminConstSysUserIdentityPurpose
// 来源：packages/platform-any/contract/src/security.ts —— 40119 安全等级
export const WalnutAdminConstSecurityLevel = mod.WalnutAdminConstSecurityLevel
// 来源：packages/platform-any/contract/src/permissions.ts —— 权限码（C3 上收）
export const SystemPermissions = mod.SystemPermissions
// 来源：packages/platform-any/contract/src/response-code.ts —— 业务响应码
export const WalnutAdminConstAppResponseCode = mod.WalnutAdminConstAppResponseCode
// 来源：packages/platform-any/contract/src/role.ts —— 角色名 / 角色模式（seed fixture 与 DB 断言）
export const Role = mod.Role
export const RoleMode = mod.RoleMode
// 来源：packages/platform-any/contract/src/setting.ts —— force-quit 策略（socket 帧断言）
export const WalnutAdminConstAppSettingForceQuitStrategy =
  mod.WalnutAdminConstAppSettingForceQuitStrategy
// 来源：packages/platform-any/contract/src/setting.ts —— 设置类型 wire 值
export const WalnutAdminConstAppSettingType = mod.WalnutAdminConstAppSettingType
// 来源：packages/platform-any/contract/src/socket.ts —— socket 服务端事件名
export const WalnutAdminSocketEvents = mod.WalnutAdminSocketEvents
// 来源：packages/platform-any/contract/src/user-lock.ts —— 锁屏模式（default / idle / security）
export const LockModeConst = mod.LockModeConst
// 来源：packages/platform-any/contract/src/client.ts —— 客户端形态（admin-web / admin-desktop / ...）
export const ClientType = mod.ClientType
// 来源：packages/platform-any/contract/src/desktop.ts —— 桌面端设备密钥与摘要签名契约
export const DESKTOP_APPROVE_SIGN_CONTEXT = mod.DESKTOP_APPROVE_SIGN_CONTEXT
export const DESKTOP_DEVICE_KEY_ALG = mod.DESKTOP_DEVICE_KEY_ALG
export const DESKTOP_SUMMARY_SIGN_CONTEXT = mod.DESKTOP_SUMMARY_SIGN_CONTEXT
export const DESKTOP_SUMMARY_VERSION = mod.DESKTOP_SUMMARY_VERSION
// 来源：packages/platform-any/contract/src/routes.ts —— 认证 / 安全 / 系统 / 应用路由
export const AppRoutes = mod.AppRoutes
export const AuthRoutes = mod.AuthRoutes
export const SecurityRoutes = mod.SecurityRoutes
export const SystemRoutes = mod.SystemRoutes
export const SystemEndpointRoutes = mod.SystemEndpointRoutes
