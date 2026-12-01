/**
 * User Module Constants
 * （C5：性别值集上收 `@walnut/contract/domain`，本文件退化为 re-export 壳；
 * 性别是 GB 标准的**数值**枚举 0 / 1 / 2 / 9 —— 字典 gbt_sex 是字符串，C7 对齐，
 * wire / DTO 面保持数值。）
 */

export { SysUserGenderConst, type SysUserGenderConstType } from '@walnut/contract/domain'
