import type { Router } from 'vue-router'
import { createAfterEachGuard } from './afterEach'
import { createBeforeEachGuard } from './beforeEach'
import { createDeviceBlockGuard } from './modules/device-block'
import { createRouteParamEncryptGuard } from './modules/encrypt/params'
import { createRouteQueryEncryptGuard } from './modules/encrypt/querys'
import { createLeaveTipGuard } from './modules/leaveTip'
import { createLoadingbarGuard } from './modules/loadingbar'
import { createLockGuard } from './modules/lock'
import { createRestoreAuthGuard } from './modules/restore-auth.guard'

// https://router.vuejs.org/guide/advanced/navigation-guards#The-Full-Navigation-Resolution-Flow
// The Full Navigation Resolution Flow
// 1. Navigation triggered.
export function createRouterGuard(router: Router) {
  // 3A：必须在其它 beforeEach 之前跑完「内存 AT 恢复」——否则 beforeEach 会把
  // 「内存里暂时没有 AT」误判成未登录，直接把用户送到 /auth。
  createRestoreAuthGuard(router)
  createLoadingbarGuard(router)
  createLeaveTipGuard(router)
  createLockGuard(router)
  createDeviceBlockGuard(router)
  createBeforeEachGuard(router)
  createAfterEachGuard(router)
  createRouteParamEncryptGuard(router)
  createRouteQueryEncryptGuard(router)
}
