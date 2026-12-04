import type { LocaleType } from '@walnut/contract'
import { appendRoute } from '@walnut/client/api/path'
import { SystemEndpointRoutes } from '@walnut/contract'
import { createFetchHttpClient } from '@/http/fetch-client'

/**
 * 本批唯一的真实后端调用：匿名语言包端点。
 * base 由宿主注入（浏览器 `/api` 走 Vite proxy，原生壳走绝对地址），API 模块只认 contract 路径。
 */
const http = createFetchHttpClient({
  baseURL: import.meta.env.VITE_API_BASE_URL,
})

export function fetchLocaleMessage(locale: LocaleType) {
  return http.get<Record<string, string | null>>({
    url: appendRoute(SystemEndpointRoutes.LOCALE_MESSAGE, locale),
  })
}
