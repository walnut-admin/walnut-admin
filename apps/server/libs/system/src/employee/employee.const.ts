/**
 * 职工状态（varchar + CHECK，取值真源在 `@walnut/contract/domain`）：
 * probation 试用期 / active 在职 / resigned 离职。
 *
 * 语义边界：状态是**人事事实**，不驱动账号生命周期 —— 离职（resigned）不删除、不自动
 * 解绑 sys_user 账号（账号侧禁用/删除走自己的通道），见 employee.entity 头注释。
 *
 * C5：值集上收 contract，本文件退化为 re-export 壳。
 */

export { type ISysEmployeeStatus, SysEmployeeStatusConst } from '@walnut/contract/domain'
