import { applyDecorators } from '@nestjs/common'
import {
  IsBooleanString,
  IsEmail,
  IsIn,
  IsIP,
  IsLowercase,
  IsNotEmpty,
  isNumber,
  IsNumberString,
  IsOptional,
  IsPhoneNumber,
  IsString,
  IsUppercase,
  IsUrl,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator'

import { WalnutAdminDecoratorValidatorArray } from '../common/array.validator'
import { IsNullable } from '../common/nullable.validator'

function defaultOptions(): IWADVStrOpt {
  return {
    booleanString: false,
    numberString: false,
    upper: false,
    lower: false,
    url: false,
    phoneNumber: false,
    email: false,
    ip: false,
    nullable: false,
  }
}

export function WalnutAdminDecoratorValidatorString(
  options?: IWADVStrOpt,
  isArray?: boolean,
  arrayOptions?: IWalnutAdminDecoratorArrayOptions,
): PropertyDecorator {
  let decorators = [IsString({ each: isArray }), IsNotEmpty({ each: isArray })]

  const {
    optional,
    booleanString,
    numberString,
    upper,
    lower,
    minLen,
    maxLen,
    pattern,
    url,
    phoneNumber,
    email,
    ip,
    onlyIn,
    nullable,
  } = Object.assign(defaultOptions(), options)

  // optional：缺省即放行（IsOptional 短路本字段其余校验），与 enum/boolean/number 同口径
  if (optional) {
    decorators = [IsOptional(), ...decorators]
  }

  if (isArray) {
    decorators = WalnutAdminDecoratorValidatorArray(decorators, arrayOptions)
  }

  if (booleanString) {
    decorators.push(
      IsBooleanString({
        each: isArray,
      }),
    )
  }

  if (numberString) {
    decorators.push(IsNumberString({}, { each: isArray }))
  }

  if (upper) {
    decorators.push(
      IsUppercase({
        each: isArray,
      }),
    )
  }

  if (lower) {
    decorators.push(
      IsLowercase({
        each: isArray,
      }),
    )
  }

  if (url) {
    decorators.push(IsUrl({}, { each: isArray }))
  }

  if (phoneNumber) {
    decorators.push(
      // TODO not i18n
      // TODO need call code before
      IsPhoneNumber('CN', {
        each: isArray,
      }),
    )
  }

  if (ip) {
    decorators.push(IsIP('4', { each: isArray }))
  }

  if (email) {
    decorators.push(IsEmail({}, { each: isArray }))
  }

  if (onlyIn && onlyIn.length !== 0) {
    decorators.push(
      IsIn(onlyIn, {
        each: isArray,
      }),
    )
  }

  if (isNumber(minLen)) {
    decorators.push(
      MinLength(minLen, {
        each: isArray,
      }),
    )
  }

  if (isNumber(maxLen)) {
    decorators.push(
      MaxLength(maxLen, {
        each: isArray,
      }),
    )
  }

  // pattern 与 minLen / maxLen 同源：运行时走 Matches，OpenAPI 侧由 field/string.decorator.ts 自动翻成 schema 的 pattern（C6 结构修复）。
  // RegExp **原样**交给 Matches：class-validator 原生支持 RegExp（内部走
  // validator/lib/matches 的 pattern.test），`i` / `m` 等 flags 因此保留；只有 string 形态才走第二参 modifiers（取 source 会把 flags 静默丢掉）。
  if (pattern !== undefined) {
    decorators.push(
      pattern instanceof RegExp
        ? Matches(pattern, { each: isArray })
        : // 第二参是 modifiers（string），显式 undefined 才能把 options 放到第三参
          Matches(pattern, undefined, { each: isArray }),
    )
  }

  if (nullable) {
    decorators.push(
      IsNullable({
        each: isArray,
      }),
    )
  }

  return applyDecorators(...decorators)
}
