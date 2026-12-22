import type { NextFunction } from 'express'
import { Injectable, NestMiddleware } from '@nestjs/common'

import { ConfigService } from '@nestjs/config'
import { LocaleType } from '@walnut/contract'
import { RequestHeaders } from '@walnut/contract/http'
import { I18nService } from 'nestjs-i18n'
import { resolveAcceptLanguage } from '@/i18n/accept-language.resolver'

/**
 * `req.language`（OTP / 欢迎邮件 / OAuth 回跳等非异常通道的语言来源）。
 * `X-Language` 是 contract 枚举的显式覆盖，原样优先；缺省复用 `resolveAcceptLanguage` 归一
 * `Accept-Language`（BCP47 / 下划线 / q 权重 / 大小写），未命中回落 `app.i18n.fallback`。
 * 不能透传原始头：`zh-CN,zh;q=0.9` 不是 loader 目录名，`t(..., { lang })` 会查不到词条 → en_US。
 * supported 取自 I18nService，与 WalnutAcceptLanguageResolver 同源，保证邮件与异常文案同语言。
 */

function nonEmptyHeaderString(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value

  return raw === undefined || raw === '' ? undefined : raw
}

@Injectable()
export class LanguageMiddleware implements NestMiddleware {
  constructor(
    private readonly configService: ConfigService,
    private readonly i18nService: I18nService,
  ) {}

  use(req: IWalnutAdminExpressRequest, _res: IWalnutAdminExpressResponse, next: NextFunction) {
    const explicitLanguage =
      nonEmptyHeaderString(req.headers[RequestHeaders.LANGUAGE]) ??
      nonEmptyHeaderString(req.headers[RequestHeaders.LANGUAGE.toLowerCase()])

    const acceptLanguage = resolveAcceptLanguage(
      req.headers['accept-language'],
      this.i18nService.getSupportedLanguages(),
    )

    // `APP_I18N_FALLBACK` 是 env 注册表的必填项（缺失在启动期就被拦），与旧实现同样信任读取值。
    const fallback = this.configService.get<LocaleType>('app.i18n.fallback') as LocaleType

    if (explicitLanguage !== undefined) {
      req.language = explicitLanguage as LocaleType
    } else if (acceptLanguage !== undefined) {
      req.language = acceptLanguage as LocaleType
    } else {
      req.language = fallback
    }

    next()
  }
}
