import { AuthRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/axios/instance'

/**
 * @description get github oauth uri
 */
export function getGitHubURIAPI() {
  return getAppAxios().get<string>({
    url: AuthRoutes.OAUTH_GITHUB_URL,
  })
}

/**
 * @description get gitee oauth uri
 */
export function getGiteeURIAPI() {
  return getAppAxios().get<string>({
    url: AuthRoutes.OAUTH_GITEE_URL,
  })
}
