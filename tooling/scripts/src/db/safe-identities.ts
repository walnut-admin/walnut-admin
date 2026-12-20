/**
 * 内置 safe 账号 / 角色的固定 UUID —— 与 `apps/server/libs/const/src/role/index.ts` 的
 * `WalnutAdminConstSafeUserId` / `WalnutAdminConstSafeRoleId` **逐字一致**（tooling 不 import
 * server lib，值在这里镜像；`db:auth-readiness` 的用例会读 server 源码做对拍）。
 *
 * 为什么 readiness 要认这组 id：删除保护（`user.crud.service.ts` 的 `SAFE_USER_UUID_SET`）、
 * safe role 赋值拦截（`role-assignment.ts`）与 `db:audit:junctions` 的「非内置账号挂 root/
 * developer」判据**都只认这组 uuid**。账号叫 root 但 id 不是内置值 = 登录也许能过，但保护
 * 层认不出它，属于必须修掉的漂移。
 */
export const SAFE_ROOT_USER_ID = '7323c6ec-322f-588d-bb6a-81a768912c35'
export const SAFE_DEVELOPER_USER_ID = 'fb053bc0-db73-559f-b01e-6d2f51b1d242'
export const SAFE_ROOT_ROLE_ID = '3055c85c-8f55-53c9-8c7a-366fef0a8183'
export const SAFE_DEVELOPER_ROLE_ID = 'eeb5619e-48ef-52a9-860a-c3d90dc5b97c'

export const SAFE_USER_IDS = [SAFE_ROOT_USER_ID, SAFE_DEVELOPER_USER_ID] as const
export const SAFE_ROLE_IDS = [SAFE_ROOT_ROLE_ID, SAFE_DEVELOPER_ROLE_ID] as const
