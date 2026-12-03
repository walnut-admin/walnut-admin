import { BATCH_ID_SEPARATOR } from '@walnut/contract/id'

// C4（S1）：批量 id 分隔符的**真源**在 `@walnut/contract/id`；本文件只做常量转发，
// 不再写第二份字面量。`WalnutAdminConstAppConfig` 的引用面保持不变。
export { BATCH_ID_SEPARATOR }

export const WalnutAdminConstAppConfig = {
  idSeparator: BATCH_ID_SEPARATOR,
  deleteField: 'id',
  deleteManyField: 'ids',
} as const
