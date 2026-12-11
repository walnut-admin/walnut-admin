declare global {
  // validate
  interface IWalnutAdminDecoratorValidatorBooleanOptions {
    /**
     * 可缺省：缺省时跳过本字段全部校验，其余值（true / false）仍按布尔校验。
     *
     * **同时进 swagger**：`field/boolean.decorator.ts` 把它翻成 `ApiPropertyOptional`
     * （`required: false`）—— 可选性的真源只有这一个开关，别在 `swaggerOptions` 里
     * 再写一遍 `required`（写了会覆盖它，两处必然漂移）。
     *
     * 与「字段装饰器传 `default`」的区别：`default` 进的是 `schema.default`（语义是
     * 「不传时按这个值算」）；本项只表达「可以不传」，不替调用方给默认值。
     */
    optional?: boolean
  }

  type IWADVBoolOpt = IWalnutAdminDecoratorValidatorBooleanOptions

  // transform
  interface IWalnutAdminDecoratorTransformerBooleanRequestOptions {
    stringBoolean?: boolean
  }

  type IWADTBoolReqOpt = IWalnutAdminDecoratorTransformerBooleanRequestOptions

  interface IWalnutAdminDecoratorTransformerBooleanResponseOptions {
    stringBoolean?: boolean
  }

  type IWADTBoolResOpt = IWalnutAdminDecoratorTransformerBooleanResponseOptions

  interface IWalnutAdminDecoratorTransformBooleanOptions extends IWalnutAdminDecoratorTransformOptions<
    IWalnutAdminDecoratorTransformerBooleanRequestOptions,
    IWalnutAdminDecoratorTransformerBooleanResponseOptions
  > {}

  type IWADTBoolOpt = IWalnutAdminDecoratorTransformBooleanOptions

  // field option
  interface IWalnutAdminDecoratorFieldBooleanOptions extends IWalnutAdminDecoratorBasicOptions<
    IWalnutAdminDecoratorValidatorBooleanOptions,
    IWalnutAdminDecoratorTransformBooleanOptions
  > {}

  type IWADBoolOpt = IWalnutAdminDecoratorFieldBooleanOptions
}

export {}
