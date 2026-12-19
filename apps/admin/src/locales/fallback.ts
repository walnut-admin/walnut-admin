import { useAppI18n } from '@/locales/index'

/**
 * 新增界面文案的渐进式 i18n：语言包唯一真源在服务端 `sys_locale`，若 key 尚未入库，
 * 用 `tr(key, zh_CN, en_US, params?)` 展示可读的本地兜底，避免界面直接显示原始 key；
 * `sys_locale` 补齐同名 key 后自动切换为库里的文案。
 */
export function interpolateFallbackMessage(
  template: string,
  params?: Record<string, unknown>,
): string {
  if (!params) return template

  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name]
    return value === undefined || value === null ? match : String(value)
  })
}

export function pickLocaleFallback(
  locale: string | null | undefined,
  zh_CN: string,
  en_US: string,
): string {
  return String(locale ?? '')
    .toLowerCase()
    .startsWith('zh')
    ? zh_CN
    : en_US
}

export interface IResolveAppFallbackTextOptions {
  hasKey: boolean
  translate: () => unknown
  locale: string | null | undefined
  zh_CN: string
  en_US: string
  params?: Record<string, unknown>
}

/** 纯决策（可单测）：key 存在时用 i18n 翻译，否则按当前语言选本地兜底并插值参数。 */
export function resolveAppFallbackText(options: IResolveAppFallbackTextOptions): string {
  if (options.hasKey) return String(options.translate())

  return interpolateFallbackMessage(
    pickLocaleFallback(options.locale, options.zh_CN, options.en_US),
    options.params,
  )
}

export function useAppFallbackI18n() {
  const { t, te, locale } = useAppI18n()

  function tr(key: string, zh_CN: string, en_US: string, params?: Record<string, unknown>): string {
    return resolveAppFallbackText({
      hasKey: te(key),
      translate: () => (params === undefined ? t(key) : t(key, params)),
      locale: locale.value as string | null | undefined,
      zh_CN,
      en_US,
      params,
    })
  }

  return { t, te, locale, tr }
}
