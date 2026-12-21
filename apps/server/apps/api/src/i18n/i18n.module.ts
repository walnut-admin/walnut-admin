import { join } from 'node:path'
import { Module } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { isDev } from '@walnut-server/config/utils/env'
import { RequestHeaders } from '@walnut/contract/http'

import {
  AcceptLanguageResolver,
  HeaderResolver,
  I18nJsonLoader,
  I18nModule,
  QueryResolver,
} from 'nestjs-i18n'
import { WalnutAcceptLanguageResolver } from './accept-language.resolver'

/**
 * 请求语言解析链（顺序即优先级，单测复用同一份）：X-Language → ?xl= → Accept-Language 归一
 * （BCP47 / 下划线 → 受支持目录名，保留 q 偏好）→ 内置 AcceptLanguageResolver 兜底
 * （supported 改成 BCP47 码时仍可用；匹配不到返回 null → 中间件按 fallbackLanguage）。
 */
export function createAppI18nResolvers() {
  return [
    new HeaderResolver([RequestHeaders.LANGUAGE, RequestHeaders.LANGUAGE.toLowerCase()]),
    new QueryResolver(['xl']),
    new WalnutAcceptLanguageResolver(),
    new AcceptLanguageResolver(),
  ]
}

@Module({
  imports: [
    I18nModule.forRootAsync({
      // nestjs-i18n 的 I18nAsyncOptions 继承 Pick<ModuleMetadata, 'imports'>，
      // Nest 12 下该别名解析退化后 imports 变必填 —— 显式给空数组
      imports: [],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        fallbackLanguage: configService.get('app.i18n.fallback') as string,
        loaderOptions: {
          path: join(import.meta.dirname, '../i18n/'),
          watch: true,
        },
        logging: isDev,
      }),

      resolvers: createAppI18nResolvers(),
      loader: I18nJsonLoader,
    }),
  ],
  providers: [],
  exports: [],
})
export class AppI18nModule {}
