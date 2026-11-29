import { WalnutAdminDecoratorFieldString } from '@walnut-server/decorators/field'

import type { LocaleType } from '@walnut/contract'
import { Locale } from '@walnut/contract'

export class SysLocaleMessageDTO {
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'language short',
    },
    validateOptions: {
      onlyIn: [...Object.values(Locale)],
    },
  })
  locale: LocaleType
}
