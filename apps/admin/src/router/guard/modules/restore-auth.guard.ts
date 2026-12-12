import type { Router } from 'vue-router'
import { createRestoreAuthHandler } from '@/router/guard/modules/restore-auth'
import { mainoutConst } from '@/router/routes/mainout'
import { useAppStoreRoute } from '@/store/modules/app/app-route'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'
import { requestSessionKey } from '@/store/modules/user/session-key-sync'
import { clearSessionMarker, hasSessionMarker } from '@/store/modules/user/session-marker'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'

/**
 * 把纯恢复决策接到真实 store / BroadcastChannel / 路由上。
 *
 * 必须注册在 `createBeforeEachGuard` **之前**：beforeEach 的第一条业务判断就是
 * `!userStoreAuth.getAccessToken → 去登录页`，restore 没跑完就进去会被误判为未登录。
 */
export function createRestoreAuthGuard(router: Router) {
  const userStoreAuth = useAppStoreUserAuth()
  const appStoreSecurity = useAppStoreSecurity()
  const appStoreRoute = useAppStoreRoute()

  const handler = createRestoreAuthHandler({
    getAccessToken: () => userStoreAuth.getAccessToken ?? '',
    hasSessionMarker,
    getSessionKey: () => appStoreSecurity.getSessionKey ?? '',
    isWhiteListed: (path) => appStoreRoute.isPathInWhiteList(path),
    requestSessionKey,
    applySessionKey: (sessionKey) => appStoreSecurity.setSessionKey(sessionKey),
    refreshAccessToken: () => userStoreAuth.GetNewATWithRT(),
    clearSessionMarker,
    loginLocation: { path: mainoutConst.auth.path, replace: true },
  })

  router.beforeEach(handler)
}
