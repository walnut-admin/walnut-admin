import type { ApiPath } from '@walnut/api-types'
import { AuthRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * @description get github oauth uri
 */
export function getGitHubURIAPI() {
  return getAppAxios().get<string>({
    url: AuthRoutes.OAUTH_GITHUB_URL satisfies ApiPath,
  })
}

/**
 * @description get gitee oauth uri
 */
export function getGiteeURIAPI() {
  return getAppAxios().get<string>({
    url: AuthRoutes.OAUTH_GITEE_URL satisfies ApiPath,
  })
}
