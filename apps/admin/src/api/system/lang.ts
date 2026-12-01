import type { ApiPath, SystemLang, SystemLangPublicListItem } from '@walnut/api-types'
import { SystemEndpointRoutes, SystemRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { BaseAPI } from '../base'

export const langAPI = new BaseAPI<SystemLang>({
  baseAPI: SystemRoutes.LANG,
})

/**
 * @description get language lists from back end, used for language change
 * This should only called once in appStoreLocalePicker component
 */
export async function getLangListPublicAPI() {
  const lists = await getAppAxios().get<SystemLangPublicListItem[]>({
    url: SystemEndpointRoutes.LANG_LIST_PUBLIC satisfies ApiPath,
  })

  return lists.map((i) => ({
    value: i.lang!,
    label: i.description!,
  }))
}
