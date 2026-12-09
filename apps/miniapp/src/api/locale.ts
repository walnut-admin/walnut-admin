import type { LocaleType } from '@walnut/contract'
import { SystemEndpointRoutes } from '@walnut/contract'
import { httpClient } from '@/http/axios-client'

/**
 * 语言包消息映射：message key → 译文（server 侧 nullable 的列）。
 * 与 `apps/mobile-app/src/api/locale.ts` 的返回形状一致，便于后续多端对齐。
 */
export type LocaleMessages = Record<string, string | null>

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
