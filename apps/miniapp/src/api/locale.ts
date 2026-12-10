import type { LocaleType } from '@walnut/contract'
import type { LocaleMessages } from '@walnut/utils/i18n-messages'
import { SystemEndpointRoutes } from '@walnut/contract'
import { httpClient } from '@/http/axios-client'

/**
 * 语言包消息映射：message key → 译文（server 侧 nullable 的列）。
 * 形状与查表语义的真源在 `@walnut/utils/i18n-messages`（与 mobile-app 等客户端同源）。
 */

/**
 * `GET /system/locale/message/{locale}`（匿名可达）。
 *
 * 路由真源：`apps/server/apps/api/src/modules/system/locale/locale.controller.ts`
 * （`@Controller(SystemRoutes.LOCALE)` + `@Get('/message/:locale')`）；前缀常量取
 * `@walnut/contract` 的 `SystemEndpointRoutes.LOCALE_MESSAGE`，不在 app 内写字面量。
 */
export function getLocaleMessages(locale: LocaleType): Promise<LocaleMessages> {
  return httpClient.get<LocaleMessages>({
    url: `${SystemEndpointRoutes.LOCALE_MESSAGE}/${locale}`,
  })
}
