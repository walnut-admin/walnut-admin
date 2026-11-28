import { applyDecorators } from '@nestjs/common'

export function WalnutAdminDecoratorTransformerEnum(
  _options?: IWADTEnumOpt,
  _isArray?: boolean,
): PropertyDecorator {
  const decorators: PropertyDecorator[] = []

  return applyDecorators(...decorators)
}
