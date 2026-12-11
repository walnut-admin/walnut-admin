declare global {
  // validate
  interface IWalnutAdminDecoratorValidatorEnumOptions {
    /**
     * 允许字面量 `false` 绕过枚举校验（批次 1 · `sort[].order`）。
     *
     * 契约里 `SortOrder = 'ascend' | 'descend' | false`（`contract/pagination.ts:8`），
     * `false` 表示"该列不排序"；但 `IsEnum(SortOrderValues)` 的枚举只有 ascend/descend。
     * 打开后 `false` 跳过本字段全部校验（`ValidateIf`），其余值仍走枚举。
     */
    allowFalseValue?: boolean
    /**
     * 可缺省：缺省时跳过本字段全部校验（`IsOptional`），其余值仍走枚举 + 非空。
     *
     * **同时进 swagger**：`field/enum.decorator.ts` 把它翻成 `ApiPropertyOptional`
     * （`required: false`）—— 可选性的真源只有这一个开关，别在 `swaggerOptions` 里
     * 再写一遍 `required`。
     */
    optional?: boolean
  }

  type IWADVEnumOpt = IWalnutAdminDecoratorValidatorEnumOptions

  // transform
  interface IWalnutAdminDecoratorTransformerEnumRequestOptions {}

  type IWADTEnumReqOpt = IWalnutAdminDecoratorTransformerEnumRequestOptions

  interface IWalnutAdminDecoratorTransformerEnumResponseOptions {}

  type IWADTEnumResOpt = IWalnutAdminDecoratorTransformerEnumResponseOptions

  interface IWalnutAdminDecoratorTransformEnumOptions extends IWalnutAdminDecoratorTransformOptions<
    IWalnutAdminDecoratorTransformerEnumRequestOptions,
    IWalnutAdminDecoratorTransformerEnumResponseOptions
  > {}

  type IWADTEnumOpt = IWalnutAdminDecoratorTransformEnumOptions

  // field option
  interface IWalnutAdminDecoratorFieldEnumOptions extends IWalnutAdminDecoratorBasicOptions<
    IWalnutAdminDecoratorValidatorEnumOptions,
    IWalnutAdminDecoratorTransformEnumOptions
  > {}

  type IWADEnumOpt = IWalnutAdminDecoratorFieldEnumOptions
}

export {}
