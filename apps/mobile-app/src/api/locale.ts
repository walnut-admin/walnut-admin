import type { LocaleType } from '@walnut/contract'
import { appendRoute } from '@walnut/client/api/path'
import { SystemEndpointRoutes } from '@walnut/contract'
import { http } from '@/http/http'

/**
 * 匿名语言包端点（共享层烟测用）。
 * base / 会话 / 设备头由 `@/http/http` 的单例统一注入，API 模块只认 contract 路径。
 */
export function fetchLocaleMessage(locale: LocaleType) {
  return http.get<Record<string, string | null>>({
    url: appendRoute(SystemEndpointRoutes.LOCALE_MESSAGE, locale),
  })
}
