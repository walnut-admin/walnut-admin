import type { SelectOption } from 'naive-ui'

/**
 * ISO 3166-1 alpha-2 国家码（大写）。
 *
 * 刻意用 `string` 而不是 `libphonenumber-js` 的 `CountryCode`：那会把一个能力库的类型面
 * 绑进 composite 层（libphonenumber-js 是 `@walnut/ui-plugin` 的 optional peer）。
 * 结构上原联合类型是它的子集，宿主传 `CountryCode` / `CountryCode[]` 仍然成立。
 */
export type ICompExtraCountryCallingSelectCode = string

export interface ICompExtraCountryCallingSelectProps {
  preferred?: boolean
  flag?: boolean
  disabled?: boolean
  whiteList?: ICompExtraCountryCallingSelectCode[]
  blackList?: ICompExtraCountryCallingSelectCode[]
  autoDefaultCountry?: boolean
  /**
   * `autoDefaultCountry` 在线时使用的默认国家码，由宿主注入（admin 侧读 geo store）。
   * 不传时保留当前值；离线仍按 `navigator.language` 推断，与迁移前一致。
   */
  defaultCountry?: ICompExtraCountryCallingSelectCode
}

export type ICompExtraCountryCallingSelectOption = SelectOption & {
  name: string
  iso2: string
  dialCode: string
  priority: number
  areaCodes?: string
}
