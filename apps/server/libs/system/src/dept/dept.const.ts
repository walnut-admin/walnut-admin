/**
 * 部门状态（varchar + CHECK，取值真源在 `@walnut/contract/domain`）。
 * migration `ck_dept_status` / DTO 的 IsEnum 元数据都按该值集校验（C5：值集上收，
 * 本文件退化为 re-export 壳）。新增枚举值先改 contract。
 */

export { type ISysDeptStatus, SysDeptStatusConst } from '@walnut/contract/domain'
