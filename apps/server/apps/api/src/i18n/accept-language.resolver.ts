import type { ExecutionContext } from '@nestjs/common'
import type { I18nResolver } from 'nestjs-i18n'
import { Injectable } from '@nestjs/common'

/**
 * `Accept-Language` 归一 resolver：把 BCP47 / 下划线语言码（zh-CN、zh_CN、zh、en-US…）映射到
 * I18nJsonLoader 的 supported 目录名（zh_CN / en_US），保留 q 偏好。
 *
 * 内置 AcceptLanguageResolver 用 BCP47 pick 比对目录名，上述取值全部返回 null（实测）→ native
 * 只发 Accept-Language 时所有异常 msg 落 fallback en_US。本 resolver 只处理该头；X-Language / ?xl=
 * 由前面的 HeaderResolver / QueryResolver 原样优先（admin 路径不变）。匹配规则：同语言同 region
 * 优先，否则同主语言第一个 supported；不支持的语言返回 undefined 走 fallback；q=0 跳过。
 */

interface ParsedLanguageTag {
  language: string
  region?: string
}

/** BCP47 宽松解析：`zh_CN` / `zh-CN` / `zh-Hans-CN` / `en-US-u-hc-h12` → language + region。 */
export function parseLanguageTag(tag: string): ParsedLanguageTag | null {
  const normalized = tag.trim().replaceAll('_', '-').toLowerCase()
  if (normalized === '' || normalized === '*') return null
  const parts = normalized.split('-')
  const language = parts[0] ?? ''
  if (!/^[a-z]{2,3}$/.test(language)) return null
  // 其余子标签必须是 alphanumeric（script / region / variant / extension）；`zh-*` 之类通配不认。
  if (parts.slice(1).some((part) => !/^[a-z0-9]{1,8}$/.test(part))) return null

  let region: string | undefined
  for (const part of parts.slice(1)) {
    // 跳过 script（4 alpha）与扩展；第一个 2 alpha / 3 digit 子标签即 region。
    if (/^[a-z]{2}$/.test(part) || /^\d{3}$/.test(part)) {
      region = part
      break
    }
  }
  return region === undefined ? { language } : { language, region }
}

interface AcceptLanguagePreference {
  tag: ParsedLanguageTag
  q: number
  order: number
}

function parseQuality(params: readonly string[]): number | null {
  let q = 1
  for (const param of params) {
    const matched = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(param)
    if (matched === null) continue
    const value = Number(matched[1])
    if (!Number.isFinite(value) || value < 0 || value > 1) return null
    q = value
  }
  return q
}

/**
 * 纯函数（可单测）：`Accept-Language` 请求头 + supported 列表 → 命中的 supported 语言码。
 * 无法匹配（无头 / 只有不支持的语言 / `*` / 畸形 / 全部 q=0）→ `undefined`（交中间件 fallback）。
 */
export function resolveAcceptLanguage(
  header: string | readonly string[] | undefined | null,
  supported: readonly string[],
): string | undefined {
  const supportedEntries = supported
    .map((raw) => ({ raw, tag: parseLanguageTag(raw) }))
    .filter((entry): entry is { raw: string; tag: ParsedLanguageTag } => entry.tag !== null)
  if (supportedEntries.length === 0) return undefined

  const rawHeader = Array.isArray(header) ? header.join(',') : header
  if (typeof rawHeader !== 'string' || rawHeader.trim() === '') return undefined

  const preferences: AcceptLanguagePreference[] = []
  rawHeader.split(',').forEach((part, order) => {
    const [rawTag, ...params] = part.split(';')
    const tag = parseLanguageTag(rawTag ?? '')
    if (tag === null) return
    const q = parseQuality(params)
    if (q === null || q <= 0) return
    preferences.push({ tag, q, order })
  })

  // 高 q 优先；同 q 保持请求头顺序（Array.prototype.sort 稳定）。
  preferences.sort((a, b) => b.q - a.q || a.order - b.order)

  for (const preference of preferences) {
    const { language, region } = preference.tag
    const exact =
      region === undefined
        ? undefined
        : supportedEntries.find(
            (entry) => entry.tag.language === language && entry.tag.region === region,
          )
    const match = exact ?? supportedEntries.find((entry) => entry.tag.language === language)
    if (match !== undefined) return match.raw
  }
  return undefined
}

interface AcceptLanguageRequest {
  headers?: Record<string, string | string[] | undefined>
  raw?: { headers?: Record<string, string | string[] | undefined> }
  i18nService?: { getSupportedLanguages?: () => readonly string[] }
}

@Injectable()
export class WalnutAcceptLanguageResolver implements I18nResolver {
  resolve(context: ExecutionContext): string | undefined {
    if (context.getType() !== 'http') return undefined
    const req = context.switchToHttp().getRequest<AcceptLanguageRequest>()
    const headers = req?.raw?.headers ?? req?.headers
    const raw = headers?.['accept-language']
    const supported = req?.i18nService?.getSupportedLanguages?.()
    if (!Array.isArray(supported) || supported.length === 0) return undefined
    return resolveAcceptLanguage(raw, supported)
  }
}
