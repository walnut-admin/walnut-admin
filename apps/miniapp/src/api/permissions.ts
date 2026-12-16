import type { HttpClient } from '@/http/http-client'
import type {
  NavigationMenuMeta,
  NavigationMenuNode,
  NavigationPermissionPayload,
} from '@/navigation/menu-projection'
import type { NavigationPermissionRequirement } from '@/navigation/permission-match'
import { AuthRoutes } from '@walnut/contract'
import { httpClient } from '@/http/axios-client'

/**
 * `GET /auth/permissions`（JWT + Device + signKey；B2 起 miniapp / mobile-app 跨 realm
 * 自助可读）→ 导航投影输入的安全转换。
 *
 * wire 真源是 server `AuthCorePermissionsDTO`（19 字段菜单 meta + 权限串 / 路由树 /
 * keepAlive 等）；投影只消费其中 `permissionMenuTree / permissionStrings /
 * indexMenuName`。转换层把远端响应当**不可信输入**处理：逐字段类型收敛、递归深度封顶、
 * 非对象 / 缺字段回落空载荷，绝不把坏数据直接喂给投影或抛异常。
 */

export const MAX_MENU_TREE_DEPTH = 32

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function booleanOrNull(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function sanitizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item === '') continue
    if (seen.has(item)) continue
    seen.add(item)
    result.push(item)
  }
  return result
}

function sanitizePermissionRequirement(value: unknown): NavigationPermissionRequirement | null {
  if (typeof value === 'string') return value

  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string')
  }

  if (isRecord(value)) {
    const permissions = value.permissions
    const mode = value.mode === 'or' ? 'or' : 'and'
    if (typeof permissions === 'string') return { permissions, mode }
    if (Array.isArray(permissions)) {
      return {
        permissions: permissions.filter((item): item is string => typeof item === 'string'),
        mode,
      }
    }
    // 形状不合法的显式权限需求按 fail-closed 处理（空列表）。
    return { permissions: [], mode }
  }

  return null
}

function sanitizeWatermark(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (
      typeof item === 'string' ||
      typeof item === 'number' ||
      typeof item === 'boolean' ||
      item === null
    ) {
      result[key] = item
    }
  }
  return result
}

function sanitizeMenuMeta(value: unknown): NavigationMenuMeta | null {
  if (!isRecord(value)) return null

  return {
    order: numberOrNull(value.order),
    ternal: stringOrNull(value.ternal),
    url: stringOrNull(value.url),
    show: booleanOrNull(value.show),
    cache: booleanOrNull(value.cache),
    status: booleanOrNull(value.status),
    affix: booleanOrNull(value.affix),
    permission: sanitizePermissionRequirement(value.permission),
    menuActiveName: stringOrNull(value.menuActiveName),
    menuActiveSameTab: booleanOrNull(value.menuActiveSameTab),
    badge: stringOrNull(value.badge),
    activeIcon: stringOrNull(value.activeIcon),
    position: booleanOrNull(value.position),
    leaveTip: booleanOrNull(value.leaveTip),
    maskUrl: booleanOrNull(value.maskUrl),
    hijackRefresh: booleanOrNull(value.hijackRefresh),
    watermark: sanitizeWatermark(value.watermark),
    transition: stringOrNull(value.transition),
    cacheKeyStrategy: stringOrNull(value.cacheKeyStrategy),
  }
}

function sanitizeMenuNodes(value: unknown, depth: number): NavigationMenuNode[] {
  if (!Array.isArray(value) || depth > MAX_MENU_TREE_DEPTH) return []

  const nodes: NavigationMenuNode[] = []
  for (const item of value) {
    if (!isRecord(item)) continue

    const node: NavigationMenuNode = {
      id: typeof item.id === 'string' ? item.id : undefined,
      type: stringOrNull(item.type),
      path: stringOrNull(item.path),
      name: stringOrNull(item.name),
      component: stringOrNull(item.component),
      title: stringOrNull(item.title),
      icon: stringOrNull(item.icon),
      meta: sanitizeMenuMeta(item.meta),
      children: sanitizeMenuNodes(item.children, depth + 1),
    }
    nodes.push(node)
  }

  return nodes
}

export function emptyNavigationPayload(): NavigationPermissionPayload {
  return {
    permissionMenuTree: [],
    permissionStrings: null,
    indexMenuName: null,
  }
}

/** 把 `GET /auth/permissions` 的（不可信）响应转换成投影输入；任何形状都不抛异常。 */
export function transformAuthPermissionsPayload(raw: unknown): NavigationPermissionPayload {
  if (!isRecord(raw)) return emptyNavigationPayload()

  return {
    permissionMenuTree: sanitizeMenuNodes(raw.permissionMenuTree, 0),
    permissionStrings: Array.isArray(raw.permissionStrings)
      ? sanitizeStringArray(raw.permissionStrings)
      : null,
    indexMenuName: typeof raw.indexMenuName === 'string' ? raw.indexMenuName : null,
  }
}

export interface PermissionsApi {
  getPermissions: () => Promise<NavigationPermissionPayload>
}

export function createPermissionsApi(client: Pick<HttpClient, 'get'>): PermissionsApi {
  return {
    async getPermissions(): Promise<NavigationPermissionPayload> {
      const raw = await client.get<unknown>({ url: AuthRoutes.PERMISSIONS })
      return transformAuthPermissionsPayload(raw)
    },
  }
}

/** 运行期单例：传输层复用 `axios-client`（AT / 设备 / 签名头统一附加）。 */
export const permissionsApi: PermissionsApi = createPermissionsApi(httpClient)
