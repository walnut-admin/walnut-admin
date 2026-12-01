import type { AppLogger, AppLoggerReadResponse, EndpointQuery } from '@walnut/api-types'
import { AppRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { BaseAPI } from '../base'
import { appendRoute } from '../path'

export const appLoggerAPI = new BaseAPI<AppLogger>({
  baseAPI: AppRoutes.LOGGER,
})

/**
 * `id` 是 list 行的 `filePath`（`<logType>/<fileName>`，对应两条路径参数）——
 * 运行时拼进 `/app/logger/{logType}/{fileName}`；`page` 从 URL 串改走 `params`，
 * query 形状由生成物的 paths 推导。
 */
export function readAppLoggerMoreAPI(id: string, page: number) {
  return getAppAxios().get<AppLoggerReadResponse>({
    url: appendRoute(AppRoutes.LOGGER, id),
    params: { page } satisfies EndpointQuery<'/app/logger/{logType}/{fileName}', 'GET'>,
  })
}
