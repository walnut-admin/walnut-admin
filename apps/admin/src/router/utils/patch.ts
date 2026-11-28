import type {
  RouteLocationNormalized,
  Router,
  RouteRecordNameGeneric,
  RouteRecordRaw,
} from 'vue-router'
import { deflateSync, strToU8 } from 'fflate'
import { Base64 } from 'js-base64'

/**
 * `patchRouter` 需要的那部分 setting-scope 能力（**结构类型**，不是对 store 模块的值 import）。
 *
 * 为什么由调用方传入（2026-11 循环依赖治理）：store 的 `onInitPrivateSettings()` 调 `patchRouter`，
 * 而 `patchRouter` 原先自己 `useAppStoreSettingScope()` —— 模块级互引 `patch ↔ setting-scope`。
 * 传进来的实例就是同一个 store（`this`）：getter 语义、读取时机（每次 addRoute 时现读）都不变。
 */
export interface AppMaskUrlScope {
  getMaskUrlStatus: boolean
  getMaskUrlValue: (route: RouteRecordRaw | RouteLocationNormalized) => boolean | undefined
}

function maskRoute(routeObj: any) {
  // 1. Convert to string
  const jsonString = JSON.stringify(routeObj)
  // 2. Compress
  const gz = deflateSync(strToU8(jsonString))
  // 3. Base64url encoding (safe for address bar)
  // true = remove padding, replace +/ with -_
  return Base64.fromUint8Array(gz, true)
}

function maskDynamicPath(plain: string) {
  const tokens = plain.match(/\/|:([^/]+)|[^/:]+/g) || []

  const encryptedPath = tokens.map((t) => {
    if (t === '/' || t.startsWith(':')) return t

    return maskRoute(t)
  })

  return plain.startsWith('/') ? encryptedPath.join('') : `/${encryptedPath.join('')}`
}

export function patchRouter(router: Router, appSettingScope: AppMaskUrlScope) {
  // Save the original methods
  const rawAddRoute = router.addRoute.bind(router)

  // Intercept addRoute
  router.addRoute = function (...args: any[]) {
    let [parentName, route] = args as [NonNullable<RouteRecordNameGeneric>, RouteRecordRaw]

    if (!appSettingScope.getMaskUrlStatus || !appSettingScope.getMaskUrlValue(route)) {
      return rawAddRoute(parentName, route)
    }

    // Support two calling forms
    if (args.length === 1) {
      route = args[0]
    }
    // Encrypt path
    if (route.path) {
      route.path = appSettingScope.getMaskUrlValue(route) ? maskDynamicPath(route.path) : route.path
    }
    // Recursively process children
    if (route.children) {
      route.children.forEach(async (child) => {
        if (child.path)
          child.path = appSettingScope.getMaskUrlValue(route)
            ? maskDynamicPath(child.path)
            : child.path
      })
    }
    return rawAddRoute(parentName, route)
  }
}
