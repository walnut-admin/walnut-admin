// Role enum — now imported directly from @walnut/contract by consumers
// Role mode 的 wire 值集已上收 @walnut/contract/role；本文件只保留 server-only 的 safe id 常量

export {
  type RoleModeType as IWalnutAdminConstRoleMode,
  RoleMode as WalnutAdminConstRoleMode,
} from '@walnut/contract/role'

// Phase 5a（B10 挂单收口）：safe id 常量收敛为 **uuid 单形态** —— PG 主键即 ETL 派生的
// v5 uuid（namespace 与派生规则见 tooling/scripts/src/db/uuid5.ts），
// Mongo hex 形态随 MongoDB 摘除一并退役（同一批 safe role/user 的 uuid 值与派生结果一致）。
const WalnutAdminConstSafeRoleUuidIds = [
  '3055c85c-8f55-53c9-8c7a-366fef0a8183',
  'eeb5619e-48ef-52a9-860a-c3d90dc5b97c',
] as const
const WalnutAdminConstSafeUserUuidIds = [
  '7323c6ec-322f-588d-bb6a-81a768912c35',
  'fb053bc0-db73-559f-b01e-6d2f51b1d242',
] as const

// root/developer role/user id（uuid）
export const WalnutAdminConstSafeUserId: string[] = [...WalnutAdminConstSafeUserUuidIds]
export const WalnutAdminConstSafeRoleId: string[] = [...WalnutAdminConstSafeRoleUuidIds]

/**
 * 公共自助注册的默认角色（最低权限，`is_read_only=false` / 零菜单；`data_scope=5` SELF）。
 * **不要**加进 contract 的 `Role`（那是 UI 的内置角色集合）。UUID 由 uuid5 派生
 * （namespace 见 `tooling/scripts/src/db/uuid5.ts`，name = `role:app-user`），迁移与 seed
 * 必须与本值逐字一致。管理端创建用户仍使用 `app.functional.role.defaultRole`。
 */
export const WalnutAdminConstAppDefaultRole = {
  ID: '929c8e52-b0f6-5971-ad1b-39b3ff548d50',
  NAME: 'app-user',
} as const
