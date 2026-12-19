import type { Router } from 'vue-router'
import { AppCoreFn1 } from '@/core'
import { useAppRouter } from '@/router/index'
import { useAppStoreLock } from '@/store/modules/app/app-lock'
import { useAppStoreMenu } from '@/store/modules/app/app-menu'
import { useAppStoreRoute } from '@/store/modules/app/app-route'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'
import { mainoutConst, mainoutMissingPermissionsRoute } from '../routes/mainout'
import { createBeforeEachHandler } from './modules/before-each'

export function createBeforeEachGuard(router: Router) {
  const handler = createBeforeEachHandler({
    getAccessToken: () => useAppStoreUserAuth().getAccessToken ?? '',
    isPathInWhiteList: (path) => useAppStoreRoute().isPathInWhiteList(path),
    getIndexMenuName: () => useAppStoreMenu().getIndexMenuName,
    getProfileId: () => useAppStoreUserProfile().profile?.id,
    fetchProfile: () => useAppStoreUserProfile().getProfile(),
    isLockedProfileError: (error) => error instanceof Error && error.message === 'User Locked',
    onInitLockState: () => useAppStoreLock().onInitLockState(),
    isLocked: () => useAppStoreLock().getLocked,
    getMenusLength: () => useAppStoreMenu().menus.length,
    runCoreFn1: () => AppCoreFn1(),
    hasRoute: (name) => useAppRouter().hasRoute(name),
    addMissingPermissionsRoute: () => {
      useAppStoreRoute().addDynamicAuthRoute(mainoutMissingPermissionsRoute)
    },
    missingPermissionsName: mainoutConst.missingPermissions.name,
    authPath: mainoutConst.auth.path,
  })

  router.beforeEach(handler)
}
