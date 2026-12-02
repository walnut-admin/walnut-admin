import type { ValueOf } from 'easy-fns-ts'
import { CacheKeyStrategy, MenuTernal, MenuType } from '@walnut/contract/menu'

// 真源在 @walnut/contract/menu —— 这里的 `AppConst*` 只是 admin 的本地词汇别名
// （视图侧统一用 AppConst 前缀，避免 contract 的模块名散进业务代码）。不要整批改直连。
export const AppConstMenuType = MenuType
export const AppConstMenuTernal = MenuTernal
export const AppConstCacheKeyStrategy = CacheKeyStrategy

export type ValueOfAppConstMenuType = ValueOf<typeof AppConstMenuType>
export type ValueOfAppConstMenuTernal = ValueOf<typeof AppConstMenuTernal>
export type ValueOfAppConstCacheKeyStrategy = ValueOf<typeof AppConstCacheKeyStrategy>
