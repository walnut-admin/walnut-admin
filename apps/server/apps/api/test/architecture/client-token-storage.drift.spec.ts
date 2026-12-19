import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'

/**
 * 端侧凭据存储门禁。
 *
 * 行为测试看不到「AT 到底落在哪个 storage」：admin 的 store / 拦截器全图会拖进 AES、IndexedDB
 * 与 OPAQUE WASM，单测成本远高于价值。这里用源码真源做机械守卫：AT 不持久化、sessionKey 用
 * sessionStorage、restore 守卫注册在 beforeEach 之前、启动序列初始化 BroadcastChannel。
 *
 * 判据只钉结构与调用面，不复制实现细节。
 */

const SERVER_ROOT = process.cwd()
const REPO_ROOT = resolve(SERVER_ROOT, '../..')
const ADMIN_SRC = resolve(REPO_ROOT, 'apps/admin/src')

function readAdmin(...segments: string[]): string {
  return readFileSync(resolve(ADMIN_SRC, ...segments), 'utf8')
}

function readRepo(...segments: string[]): string {
  return readFileSync(resolve(REPO_ROOT, ...segments), 'utf8')
}

describe('3A 端侧凭据存储门禁', () => {
  it('access token 只在内存：模块不再使用持久化 storage', () => {
    const source = readAdmin('store/modules/user/access-token.ts')

    expect(source, 'AT 模块仍在用 useAppStorageAsync').not.toContain('useAppStorageAsync')
    expect(source, 'AT 模块仍在用加密 localStorage').not.toContain('enhancedAesGcmLocalStorage')
    expect(source, 'AT 模块不得写 localStorage / sessionStorage').not.toMatch(
      /localStorage\.setItem|sessionStorage\.setItem/,
    )
    expect(source, 'hydrate 必须清理 legacy 持久化 AT').toContain('removeStorageItemsContaining')
  })

  it('access_token 只作为 legacy 清理键出现，不再被读写', () => {
    const accessToken = readAdmin('store/modules/user/access-token.ts')
    const requestAdapter = readAdmin('utils/http/business/request.ts')

    // 常量声明与清理逻辑之外，不允许出现把 ACCESS_TOKEN 当 storage key 的读写。
    expect(accessToken).toContain('AppConstPersistKey.ACCESS_TOKEN')
    expect(accessToken, 'legacy 清理必须用 removeStorageItemsContaining').toContain(
      'removeStorageItemsContaining(localStorage',
    )
    expect(requestAdapter, '请求管线不应再操作 ACCESS_TOKEN 持久化键').not.toContain(
      'AppConstPersistKey.ACCESS_TOKEN',
    )
  })

  it('旧 admin 拦截器与回滚开关已删除（唯一管线 = @walnut/request）', () => {
    for (const file of [
      'utils/http/interceptors/index.ts',
      'utils/http/interceptors/request/interceptor.ts',
      'utils/http/interceptors/response/interceptor.ts',
      'utils/http/interceptors/response/catch.ts',
    ]) {
      expect(existsSync(resolve(ADMIN_SRC, file)), `旧拦截器仍在：${file}`).toBe(false)
    }
    expect(readAdmin('utils/http/index.ts')).not.toContain('const USE_LEGACY_INTERCEPTORS')
  })

  it('sessionKey 使用 sessionStorage 适配器，TTL 仍是 24h 滑动', () => {
    const source = readAdmin('store/modules/app/app-security.ts')

    expect(source, 'sessionKey 未使用 asyncSessionStorage').toContain(
      'storage: asyncSessionStorage',
    )
    const sessionKeyBlock = source.slice(source.indexOf('AppConstPersistKey.AUTH_SESSION_KEY'))
    expect(sessionKeyBlock, 'sessionKey 的 TTL 必须是 24h').toContain('24 * 60 * 60 * 1000')
    expect(sessionKeyBlock, 'sessionKey 必须保持滑动 TTL').toContain("ttlMode: 'sliding'")

    const adapterPath = resolve(
      REPO_ROOT,
      'packages/platform-web/client/src/persistent/storage/sessionStorage.ts',
    )
    expect(existsSync(adapterPath), '缺少 sessionStorage 适配器').toBe(true)
  })

  it('restore 守卫注册在 beforeEach 之前（否则首次导航被误判未登录）', () => {
    const source = readAdmin('router/guard/index.ts')

    const restoreIndex = source.indexOf('createRestoreAuthGuard(router)')
    const beforeEachIndex = source.indexOf('createBeforeEachGuard(router)')

    expect(restoreIndex, 'router guard 未注册 restore 守卫').toBeGreaterThan(-1)
    expect(beforeEachIndex, 'router guard 未注册 beforeEach').toBeGreaterThan(-1)
    expect(restoreIndex, 'restore 守卫必须先于 beforeEach').toBeLessThan(beforeEachIndex)

    expect(
      existsSync(resolve(ADMIN_SRC, 'router/guard/modules/restore-auth.ts')),
      '缺少 restore-auth 决策模块',
    ).toBe(true)
  })

  it('启动序列初始化 BroadcastChannel，user-auth 广播登录 / 登出 / 刷新', () => {
    const bootstrap = readAdmin('App/src/bootstrap.ts')
    const userAuth = readAdmin('store/modules/user/user-auth.ts')
    const authClient = readAdmin('utils/http/business/auth-client.ts')

    expect(bootstrap, 'bootstrap 未初始化 session-key-sync').toContain('initSessionKeySync')
    // auth-sdk 接入后 sessionKey 落盘由 auth-client 的 persistence.writeSession 广播。
    expect(authClient, '登录成功后未广播 sessionKey').toContain('publishSessionKey')
    expect(userAuth, '登出时未广播').toContain('publishSignout')
    expect(userAuth, 'peer 登出必须避免广播回环').toContain('SignoutFromPeer')
    expect(userAuth, 'clearTokens 必须同步清 HAS_SESSION').toContain('clearSessionMarker')
  })

  it('has_session 是非凭据布尔标记，常量与写入点都存在', () => {
    const persistConst = readAdmin('const/persistent.ts')
    const marker = readAdmin('store/modules/user/session-marker.ts')

    expect(persistConst, '缺少 HAS_SESSION 持久化键').toContain("HAS_SESSION: 'HAS_SESSION'")
    expect(persistConst, 'ACCESS_TOKEN 必须标注为 legacy').toMatch(/legacy 待清理键/)
    expect(marker, 'HAS_SESSION 标记必须是 localStorage 布尔值').toContain('localStorage')
    expect(marker, 'HAS_SESSION 不得引用凭据键').not.toContain('AppConstPersistKey.ACCESS_TOKEN')
    expect(marker, 'HAS_SESSION 不得引用凭据键').not.toContain(
      'AppConstPersistKey.AUTH_SESSION_KEY',
    )
    expect(marker, 'HAS_SESSION 只能是固定布尔值').toContain("setItem(SESSION_MARKER_KEY, '1')")
  })

  it('小程序存储边界文档存在（3B 只文档化，不改小程序代码）', () => {
    const tokenSession = readRepo(
      'apps/docs/src/zh-CN/content/backend/permissions/token-session.md',
    )

    expect(tokenSession, '缺少小程序存储边界结论').toMatch(/小程序.*存储边界|存储边界.*小程序/)
  })
})
