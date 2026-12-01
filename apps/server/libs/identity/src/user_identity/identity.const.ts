/**
 * User Identity Module Constants
 * （C5：wire 值集上收 `@walnut/contract/identity`；本文件退化为 re-export 壳，
 * 既有 import 面不变 —— server 侧仍从 `@walnut-server/identity` 消费同一组名字。）
 *
 * 身份 type（phoneNumber / emailAddress / idCard / password）与 purpose（login /
 * security）是跨端 wire 值集（DTO 校验 + 40119 协议 + admin 安全中心共用）。
 * 真源改值必须同时改 contract 快照与 DB CHECK（`dto-entity.drift.spec.ts` 会拦）。
 */

export {
  type IWalnutAdminConstSysUserIdentityPurpose,
  type IWalnutAdminConstSysUserIdentityType,
  WalnutAdminConstSysUserIdentityPurpose,
  WalnutAdminConstSysUserIdentityType,
} from '@walnut/contract/identity'
