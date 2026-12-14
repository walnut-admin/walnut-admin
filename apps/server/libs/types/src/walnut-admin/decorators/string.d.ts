declare global {
  // validate
  interface IWalnutAdminDecoratorValidatorStringOptions {
    /**
     * 缺省即放行（`@IsOptional` 短路本字段其余校验）。与 enum / boolean / number
     * 的 `optional` 同一口径，是 DTO 可选性的唯一真源。
     */
    optional?: boolean
    booleanString?: boolean
    numberString?: boolean
    upper?: boolean
    lower?: boolean
    minLen?: number
    maxLen?: number
    /**
     * 正则约束：运行时走 class-validator 的 `Matches`，OpenAPI 侧由 field 装饰器
     * 自动同步为 schema 的 `pattern`（C6 结构修复）。显式 `swaggerOptions.pattern`
     * 优先。RegExp 的 flags（如 `i`）在**运行时保留**；schema 的 pattern 只能是
     * 字符串，文档侧取 `source`（有意不带 flags）。
     */
    pattern?: string | RegExp
    url?: boolean
    phoneNumber?: boolean
    email?: boolean
    ip?: boolean
    onlyIn?: string[]
    nullable?: boolean
  }

  type IWADVStrOpt = IWalnutAdminDecoratorValidatorStringOptions

  // transform
  interface IWalnutAdminDecoratorTransformerStringRequestOptions {
    trim?: boolean
    lower?: boolean
    upper?: boolean
    booleanString?: boolean
  }

  type IWADTStrReqOpt = IWalnutAdminDecoratorTransformerStringRequestOptions

  interface IWalnutAdminDecoratorTransformerStringResponseOptions {
    trim?: boolean
    lower?: boolean
    upper?: boolean
    booleanString?: boolean
    phoneNumberMask?: boolean
    emailMask?: boolean
  }

  type IWADTStrResOpt = IWalnutAdminDecoratorTransformerStringResponseOptions

  interface IWalnutAdminDecoratorTransformStringOptions extends IWalnutAdminDecoratorTransformOptions<
    IWalnutAdminDecoratorTransformerStringRequestOptions,
    IWalnutAdminDecoratorTransformerStringResponseOptions
  > {}

  type IWADTStrOpt = IWalnutAdminDecoratorTransformStringOptions

  // field option
  interface IWalnutAdminDecoratorFieldStringOptions extends IWalnutAdminDecoratorBasicOptions<
    IWalnutAdminDecoratorValidatorStringOptions,
    IWalnutAdminDecoratorTransformStringOptions
  > {}

  type IWADStrOpt = IWalnutAdminDecoratorFieldStringOptions
}

export {}
