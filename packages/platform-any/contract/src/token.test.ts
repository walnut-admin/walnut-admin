import type { IWalnutAdminAccessTokenPayload, IWalnutAdminIssuedAccessTokenPayload } from './token'
import { describe, expectTypeOf, it } from 'vitest'

/**
 * AT 契约与运行时的一致性。
 *
 * 这里的断言是**类型级**的：`vitest` 只做运行时 no-op，真正的红/绿由
 * `pnpm -C packages/platform-any/contract types:check` 给出。
 * - `currentRole`：`sys_user.current_role_id` 可空，签发/快照覆盖都允许 null ——
 *   契约不能只写 `string` 再用 `as string` 把可空藏起来。
 * - `sid`：新签发的 AT 一定带会话 id（登录 / 刷新两条签发链都写）；
 *   可选只用于滚动升级窗口里的旧 AT（JWT 层按无会话处理 → 40101）。
 */
describe('at 契约：currentRole / isSuper / sid', () => {
  it('currentRole 允许 null（运行时 sys_user.current_role_id 可空）', () => {
    expectTypeOf<IWalnutAdminAccessTokenPayload['currentRole']>().toEqualTypeOf<string | null>()
  })

  it('新签发 AT 的 sid 必填（旧 AT 的宽松形态由基础 payload 表达）', () => {
    expectTypeOf<IWalnutAdminIssuedAccessTokenPayload['sid']>().toEqualTypeOf<string>()
    expectTypeOf<IWalnutAdminIssuedAccessTokenPayload>().toMatchTypeOf<IWalnutAdminAccessTokenPayload>()
  })

  it('isSuper 仅作客户端提示：可选 boolean，新签发类型保持一致', () => {
    expectTypeOf<IWalnutAdminAccessTokenPayload['isSuper']>().toEqualTypeOf<boolean | undefined>()
    expectTypeOf<IWalnutAdminIssuedAccessTokenPayload['isSuper']>().toEqualTypeOf<
      boolean | undefined
    >()
  })
})
