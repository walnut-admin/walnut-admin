/**
 * 探针前置：重置 `walnut_app` 口令 + 清 app setting 缓存（等价 baseline restore 的 runtime-reset）。
 * 平时由 run.ts / baseline.ts 调用；仅 standalone probe（手动起 backend 3001）时使用。
 */
import { withPg } from '../../lib/pg.ts'
import { clearAppSettingCache, resetRuntimeRolePassword } from '../../scripts/runtime-reset.ts'

await withPg(async (client) => {
  await resetRuntimeRolePassword(client)
})
await clearAppSettingCache()
console.log('[round14-v3] runtime reset ok')
