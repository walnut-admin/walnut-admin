import type { RouteRecordRaw, RouteRecordSingleView } from 'vue-router'

export const mainoutConst = {
  root: {
    path: '/',
    name: 'Mainout',
  },
  auth: {
    path: '/auth',
    name: 'Auth',
  },
  privacyPolicy: {
    path: '/privacy-policy',
    name: 'PrivacyPolicy',
  },
  serviceAgreement: {
    path: '/service-agreement',
    name: 'ServiceAgreement',
  },
  testMainout: {
    path: '/test-mainout',
    name: 'TestMainout',
  },
  lock: {
    path: '/lock',
    name: 'Lock',
  },
  openExternal: {
    path: '/external-link',
    name: 'ExternalLink',
  },
  testFrontAuth: {
    path: '/test-front-auth',
    name: 'TestFrontAuth',
  },
  splashCursor: {
    path: '/splash-cursor',
    name: 'SplashCursor',
  },
  notAllowed: {
    path: '/not-allowed',
    name: 'AppErrorNotAllowed',
  },
  mfaRequired: {
    path: '/mfa-required',
    name: 'MfaRequired',
  },
  mfaVerified: {
    path: '/mfa-verified',
    name: 'MfaVerified',
  },
  qrConfirm: {
    path: '/qr/confirm',
    name: 'QrConfirm',
  },
  desktopDiagnostics: {
    path: '/desktop/diagnostics',
    name: 'DesktopDiagnostics',
  },
  missingPermissions: {
    path: '/missing-permissions',
    name: 'AppErrorMissingPermissions',
  },
} as const

const AppAuthRoute: RouteRecordSingleView = {
  name: mainoutConst.auth.name,
  path: mainoutConst.auth.path,
  component: () => import('../../views/auth/index.vue'),
  meta: {
    title: 'sys.menu.auth',
    _auth: false,
  },
}

const AppAuthPrivacyPolicyRoute: RouteRecordSingleView = {
  name: mainoutConst.privacyPolicy.name,
  path: mainoutConst.privacyPolicy.path,
  component: () => import('../../views/auth/privacy-policy.vue'),
  meta: {
    title: 'form.app.auth.pp',
    _auth: false,
  },
}

const AppAuthServiceAgreementRoute: RouteRecordSingleView = {
  name: mainoutConst.serviceAgreement.name,
  path: mainoutConst.serviceAgreement.path,
  component: () => import('../../views/auth/service-agreement.vue'),
  meta: {
    title: 'form.app.auth.sa',
    _auth: false,
  },
}

const testMainoutRoute: RouteRecordRaw = {
  name: mainoutConst.testMainout.name,
  path: mainoutConst.testMainout.path,
  component: () => import('../../views/features/test-mainout.vue'),
  meta: {
    _auth: false,
  },
}

const testFrontAuthRoute: RouteRecordRaw = {
  name: mainoutConst.testFrontAuth.name,
  path: mainoutConst.testFrontAuth.path,
  component: () => import('../../views/features/test-frontAuth.vue'),
  meta: {
    _auth: true,
  },
}

// for fun
const splashCursorRoute: RouteRecordRaw = {
  name: mainoutConst.splashCursor.name,
  path: mainoutConst.splashCursor.path,
  component: () => import('../../views/features/splash-cursor.vue'),
  meta: {
    _auth: false,
  },
}

export const mainoutExternalLinkRoute: RouteRecordRaw = {
  name: mainoutConst.openExternal.name,
  path: mainoutConst.openExternal.path,
  component: () => import('../../views/features/external-link.vue'),
  meta: {
    _auth: true,
  },
}

const mainoutNotAllowedRoute: RouteRecordSingleView = {
  name: mainoutConst.notAllowed.name,
  path: mainoutConst.notAllowed.path,
  component: () => import('../../views/error/NotAllowed/index.vue'),
  meta: {
    title: 'app.base.notAllowed',
    // 错误页本身是公开页面：登录前被风控 / IP 黑名单拒绝也要能看到原因，
    // 因此显式 `_auth: false`（不再靠白名单绕过 `_auth: true`）。
    _auth: false,
  },
}

export const mainoutLockRoute: RouteRecordSingleView = {
  name: mainoutConst.lock.name,
  path: mainoutConst.lock.path,
  component: () => import('../../components/App/AppLock/lock.vue'),
  meta: {
    title: 'app.intro.lock',
    _auth: true,
    // 需要 AT，但必须跳过 profile/menu 请求（锁定态 getProfile 会被 40118 拦住）。
    _authFlow: true,
  },
}

export const mainoutMfaRequiredRoute: RouteRecordSingleView = {
  name: mainoutConst.mfaRequired.name,
  path: mainoutConst.mfaRequired.path,
  component: () => import('../../views/error/MfaRequired/index.vue'),
  meta: {
    title: 'sys.menu.mfaRequired',
    _auth: true,
    _authFlow: true,
  },
}

export const mainoutMfaVerifiedRoute: RouteRecordSingleView = {
  name: mainoutConst.mfaVerified.name,
  path: mainoutConst.mfaVerified.path,
  component: () => import('../../views/error/MfaVerified/index.vue'),
  meta: {
    title: 'sys.menu.mfaVerified',
    _auth: true,
    _authFlow: true,
  },
}

/**
 * 扫码确认页（Q2）：admin 已登录才能确认；ticket 从 URL fragment `#t=` 读取。
 *
 * 挂在 `builtinRoutes` 而不是 `mainoutRoutes`：后者整体进 `app-route` 白名单，
 * 会绕过 `router/guard/beforeEach` 的 `_auth` 判定；本页必须真正受 auth guard 保护。
 */
export const qrConfirmRoute: RouteRecordSingleView = {
  name: mainoutConst.qrConfirm.name,
  path: mainoutConst.qrConfirm.path,
  component: () => import('../../views/qr/Confirm.vue'),
  meta: {
    title: 'qr.confirm.title',
    _auth: true,
  },
}

/**
 * 桌面端 loopback 诊断页（AU-17 / D4b）：公开只读页，登录前也能排障。
 * 壳内读 preload 状态，浏览器内只做用户触发的 LNA / fixed-port hello 探测。
 */
const mainoutDesktopDiagnosticsRoute: RouteRecordSingleView = {
  name: mainoutConst.desktopDiagnostics.name,
  path: mainoutConst.desktopDiagnostics.path,
  component: () => import('../../views/desktop/diagnostics/index.vue'),
  meta: {
    _auth: false,
  },
}

export const mainoutMissingPermissionsRoute: RouteRecordSingleView = {
  name: mainoutConst.missingPermissions.name,
  path: mainoutConst.missingPermissions.path,
  component: () => import('../../views/error/MissingPermissions/index.vue'),
  meta: {
    title: 'sys.menu.missingPermissions',
    _auth: true,
    // 无权限态下的终端页：已有 AT 时直接进入，避免菜单为空反复触发 AppCoreFn1。
    _authFlow: true,
  },
}

export const mainoutRoutes: RouteRecordRaw[] = [
  AppAuthRoute,
  AppAuthPrivacyPolicyRoute,
  AppAuthServiceAgreementRoute,
  testMainoutRoute,
  testFrontAuthRoute,
  splashCursorRoute,
  mainoutNotAllowedRoute,
  mainoutDesktopDiagnosticsRoute,
]

export const mainoutRootRoute: RouteRecordRaw = {
  name: mainoutConst.root.name,
  path: mainoutConst.root.path,
  component: () => import('../../layout/mainout/index.vue'),
  children: mainoutRoutes,
}
