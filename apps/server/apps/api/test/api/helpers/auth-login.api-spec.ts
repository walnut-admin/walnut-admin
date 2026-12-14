import { describe, expect, it } from 'vitest'
import {
  attemptHttpOpaqueLogin,
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from './auth-login'

/**
 * 收集期守卫：不连 PG/Redis，只验证 auth api-spec 的公共 helper 在**收集期**
 * 能被 import —— 几十个 auth api-spec 都从这里取注册 / 登录 / 清理助手。
 *
 * 背景：这些 spec 曾在收集期全灭（`Cannot read properties of undefined (reading
 * 'config')`，0 test），而 setup/globalSetup 都正常，看起来像 OPAQUE/WASM 的顶层副作用。
 * 实际是 Vitest fsModuleCache 复用了固化了旧 vitest peer 变体 import 的转换产物
 * （integration/e2e 配置已关闭该缓存，详见各 config 注释）。本 spec 若再次收集失败，
 * 说明 helper 的顶层 import 图又引入了收集期副作用（例如把 OPAQUE 改回顶层静态 import）。
 */
describe('auth api-spec helper 收集期守卫', () => {
  it('helper 可在收集期解析（OPAQUE 延迟到调用时加载）', () => {
    expect(typeof registerRootUserFixture).toBe('function')
    expect(typeof attemptHttpOpaqueLogin).toBe('function')
    expect(typeof performHttpOpaqueLogin).toBe('function')
    expect(typeof cleanupRootUserFixture).toBe('function')
  })
})
