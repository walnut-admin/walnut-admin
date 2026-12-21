import { Controller, Get, Param } from '@nestjs/common'
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger'
import { WalnutAdminConstDecoratorRoleMode } from '@walnut-server/const/decorator/role'
import { WalnutAdminSwaggerResponseSuccessSchemeData } from '@walnut-server/decorators/swagger'
import { WalnutAdminExceptionDatabaseError } from '@walnut-server/exceptions/app/database'
import {
  WalnutAdminExceptionBadRequest,
  WalnutAdminExceptionCacheError,
  WalnutAdminExceptionForbidden,
  WalnutAdminExceptionGatewayTimeout,
  WalnutAdminExceptionHttpVersionNotSupported,
  WalnutAdminExceptionInternalServerError,
  WalnutAdminExceptionMQError,
  WalnutAdminExceptionNotFound,
  WalnutAdminExceptionRequestTimeout,
  WalnutAdminExceptionTooManyRequests,
  WalnutAdminExceptionTooManyRequestsRateLimited,
  WalnutAdminExceptionUnauthorized,
} from '@walnut-server/exceptions/base.exception'
import {
  WalnutAdminExceptionDataExists,
  WalnutAdminExceptionDataStale,
  WalnutAdminExceptionInvalidID,
  WalnutAdminExceptionRequestDataError,
} from '@walnut-server/exceptions/base/400'

import {
  WalnutAdminExceptionDataNotFound,
  WalnutAdminExceptionRouteNotFound,
} from '@walnut-server/exceptions/base/404'

import {
  WalnutAdminExceptionBlackListPathDetected,
  WalnutAdminExceptionBotDetected,
  WalnutAdminExceptionDeviceBanned,
  WalnutAdminExceptionDeviceLocked,
  WalnutAdminExceptionDeviceNotAcceptable,
  WalnutAdminExceptionIPNotAcceptable,
  WalnutAdminExceptionNotAcceptable,
  WalnutAdminExceptionRiskTooHigh,
  WalnutAdminExceptionRiskUnavailable,
  WalnutAdminExceptionSuspiciousRequest,
  WalnutAdminExceptionUserAgentBrowserNotAcceptable,
  WalnutAdminExceptionUserAgentNotAcceptable,
  WalnutAdminExceptionUserAgentOSNotAcceptable,
} from '@walnut-server/exceptions/base/406'

import {
  WalnutAdminExceptionServiceUnavailable,
  WalnutAdminExceptionServiceUnavailableDependencyDown,
  WalnutAdminExceptionServiceUnavailableMaintenance,
} from '@walnut-server/exceptions/base/503'

import { WalnutAdminExceptionEndPointUnavailable } from '@walnut-server/exceptions/business/app'

import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionAuthzVersionStale,
  WalnutAdminExceptionCapInteractionRequired,
  WalnutAdminExceptionCapRefreshRequired,
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionClientNotAllowed,
  WalnutAdminExceptionDuplicateSignIn,
  WalnutAdminExceptionExpiredSignature,
  WalnutAdminExceptionIdentityRealmConflict,
  WalnutAdminExceptionInvalidCredential,
  WalnutAdminExceptionInvalidSignature,
  WalnutAdminExceptionMfaRequired,
  WalnutAdminExceptionMfaVerifyFailed,
  WalnutAdminExceptionNoAccessPermission,
  WalnutAdminExceptionNoAccessRolePermission,
  WalnutAdminExceptionOAuthFailed,
  WalnutAdminExceptionRefreshTokenExpired,
  WalnutAdminExceptionRefreshTokenReuseDetected,
  WalnutAdminExceptionSensitiveVerificationFailed,
  WalnutAdminExceptionSessionAbsoluteExpired,
  WalnutAdminExceptionSessionKeyChallengeInvalid,
  WalnutAdminExceptionSessionKeyInvalid,
  WalnutAdminExceptionSessionKeyRequired,
  WalnutAdminExceptionSessionKeyRevoked,
  WalnutAdminExceptionSignoutFailed,
  WalnutAdminExceptionSignupBanned,
  WalnutAdminExceptionSignVersionUnsupported,
  WalnutAdminExceptionUserBannedToSignin,
  WalnutAdminExceptionUserLocked,
  WalnutAdminExceptionWechatBindingConflict,
  WalnutAdminExceptionWechatBindTicketInvalid,
  WalnutAdminExceptionWechatCodeInvalid,
  WalnutAdminExceptionWechatPhoneRequired,
  WalnutAdminExceptionWechatRealmConflict,
  WalnutAdminExceptionWechatUpstreamRejected,
  WalnutAdminExceptionYouAreBot,
} from '@walnut-server/exceptions/business/auth'

import {
  WalnutAdminExceptionDeviceIntentAlreadyAttached,
  WalnutAdminExceptionDeviceIntentExpired,
  WalnutAdminExceptionDeviceIntentInvalid,
  WalnutAdminExceptionDeviceIntentStateConflict,
  WalnutAdminExceptionDeviceKeyConflict,
  WalnutAdminExceptionDeviceKeyInvalid,
  WalnutAdminExceptionDeviceSignatureInvalid,
  WalnutAdminExceptionQrExchangeDeviceMismatch,
  WalnutAdminExceptionQrExchangeInvalid,
  WalnutAdminExceptionQrTicketAlreadyScanned,
  WalnutAdminExceptionQrTicketExpired,
  WalnutAdminExceptionQrTicketInvalid,
  WalnutAdminExceptionQrTicketLimit,
  WalnutAdminExceptionQrTicketScannerMismatch,
  WalnutAdminExceptionQrTicketStateConflict,
} from '@walnut-server/exceptions/business/login-intent'

import {
  WalnutAdminExceptionRsaDecryptFailed,
  WalnutAdminExceptionRsaPubKeyNotFound,
} from '@walnut-server/exceptions/business/rsa'
import {
  RequireRealm,
  WalnutAdminDecoratorDevOnly,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorHasRole,
} from '@walnut-server/guards'

import type { IWalnutAdminConstAppResponseCode } from '@walnut/contract'
import { WalnutAdminPipeParamEnum } from '@walnut-server/pipes'
import { AppRoutes, Realm, Role, WalnutAdminConstAppResponseCode } from '@walnut/contract'

const Permissions = {
  TEST: 'app:error:test',
} as const

@Controller(AppRoutes.ERROR)
@ApiTags('app/error')
@RequireRealm(Realm.ADMIN)
@WalnutAdminDecoratorHasRole([Role.ROOT, Role.DEVELOPER], WalnutAdminConstDecoratorRoleMode.OR)
@WalnutAdminDecoratorHasPermission(Permissions.TEST)
export class AppErrorController {
  constructor() {}

  @Get(':code')
  // F-18（DOC-07 / DOC-09 同族）：文档此前声明 200 空壳，而实现**恒抛**（ErrorMap 覆盖
  // 40000 ~ 50500 全部响应码，没有成功路径）。这里按错误语义声明，而不是 @ApiExcludeEndpoint：
  // 这个端点的唯一用途就是演练错误壳，隐藏它会让「错误响应长什么样、有哪些响应码」在文档里彻底消失 —— 它是全站唯一能按码点播错误的入口，且 dev-only guard 已把它隔离在非生产环境外。
  @ApiParam({
    name: 'code',
    required: true,
    type: Number,
    enum: WalnutAdminConstAppResponseCode,
    description:
      'app response code to throw; a value outside the enum is rejected by the param pipe (40099)',
  })
  @ApiOkResponse({
    description:
      'Always an error envelope (this handler always throws): HTTP 200 with body.data = null, body.code = the requested code (never 20000) and body.msg = the i18n message of that code. Declared as the shared { code, msg, data } shell so the whole response-code enum stays discoverable from this endpoint.',
    schema: WalnutAdminSwaggerResponseSuccessSchemeData({ type: 'null' }),
  })
  // 4A：13 个缺 summary 的 op 之一（这个端点唯一用途是演练错误壳，summary 说明它「总是抛」）。
  @ApiOperation({
    summary: 'Throw the response code given in the path (error envelope drill, always fails)',
  })
  @WalnutAdminDecoratorDevOnly()
  error40000(
    @Param('code', new WalnutAdminPipeParamEnum(WalnutAdminConstAppResponseCode))
    code: IWalnutAdminConstAppResponseCode,
  ) {
    const ErrorMap: Partial<Record<IWalnutAdminConstAppResponseCode, new () => Error>> = {
      40000: WalnutAdminExceptionBadRequest,
      40001: WalnutAdminExceptionDataExists,
      40002: WalnutAdminExceptionInvalidID,
      40003: WalnutAdminExceptionDataStale,
      40099: WalnutAdminExceptionRequestDataError,
      40011: WalnutAdminExceptionRsaDecryptFailed,
      40012: WalnutAdminExceptionRsaPubKeyNotFound,
      40050: WalnutAdminExceptionQrTicketInvalid,
      40051: WalnutAdminExceptionQrTicketExpired,
      40052: WalnutAdminExceptionQrTicketStateConflict,
      40053: WalnutAdminExceptionQrTicketAlreadyScanned,
      40054: WalnutAdminExceptionQrTicketScannerMismatch,
      40055: WalnutAdminExceptionQrExchangeInvalid,
      40056: WalnutAdminExceptionQrExchangeDeviceMismatch,
      40057: WalnutAdminExceptionQrTicketLimit,
      40060: WalnutAdminExceptionDeviceIntentInvalid,
      40061: WalnutAdminExceptionDeviceIntentExpired,
      40062: WalnutAdminExceptionDeviceIntentStateConflict,
      40063: WalnutAdminExceptionDeviceIntentAlreadyAttached,
      40064: WalnutAdminExceptionDeviceSignatureInvalid,
      40065: WalnutAdminExceptionDeviceKeyInvalid,
      40066: WalnutAdminExceptionDeviceKeyConflict,
      40100: WalnutAdminExceptionUnauthorized,
      40101: WalnutAdminExceptionAccessTokenExpired,
      40102: WalnutAdminExceptionRefreshTokenExpired,
      40103: WalnutAdminExceptionInvalidCredential,
      40104: WalnutAdminExceptionUserBannedToSignin,
      40105: WalnutAdminExceptionNoAccessPermission,
      40106: WalnutAdminExceptionNoAccessRolePermission,
      40107: WalnutAdminExceptionOAuthFailed,
      40108: WalnutAdminExceptionSignupBanned,
      40109: WalnutAdminExceptionDuplicateSignIn,
      40110: WalnutAdminExceptionSignoutFailed,
      40111: WalnutAdminExceptionYouAreBot,
      // 40112-40117 曾整体错位（40112 挂 CapInteractionRequired 等）——按 contract response-code + 各 guard 真实抛码逐个对齐：
      // 40112 InvalidSignature / 40113 ExpiredSignature / 40114 MfaRequired /
      // 40115 MfaVerifyFailed / 40116 CapInteractionRequired / 40117 CapRefreshRequired
      40112: WalnutAdminExceptionInvalidSignature,
      40113: WalnutAdminExceptionExpiredSignature,
      40114: WalnutAdminExceptionMfaRequired,
      40115: WalnutAdminExceptionMfaVerifyFailed,
      40116: WalnutAdminExceptionCapInteractionRequired,
      40117: WalnutAdminExceptionCapRefreshRequired,
      40118: WalnutAdminExceptionUserLocked,
      40119: WalnutAdminExceptionSensitiveVerificationFailed,
      40120: WalnutAdminExceptionAuthzVersionStale,
      40121: WalnutAdminExceptionClientMismatch,
      40122: WalnutAdminExceptionClientNotAllowed,
      40123: WalnutAdminExceptionSessionAbsoluteExpired,
      40124: WalnutAdminExceptionRefreshTokenReuseDetected,
      40125: WalnutAdminExceptionSessionKeyRequired,
      40126: WalnutAdminExceptionSessionKeyInvalid,
      40127: WalnutAdminExceptionSessionKeyRevoked,
      40128: WalnutAdminExceptionSessionKeyChallengeInvalid,
      40129: WalnutAdminExceptionSignVersionUnsupported,
      40131: WalnutAdminExceptionWechatCodeInvalid,
      40132: WalnutAdminExceptionWechatUpstreamRejected,
      40133: WalnutAdminExceptionWechatBindingConflict,
      40134: WalnutAdminExceptionWechatPhoneRequired,
      40135: WalnutAdminExceptionWechatBindTicketInvalid,
      40136: WalnutAdminExceptionWechatRealmConflict,
      40137: WalnutAdminExceptionIdentityRealmConflict,
      40300: WalnutAdminExceptionForbidden,
      40400: WalnutAdminExceptionNotFound,
      40401: WalnutAdminExceptionDataNotFound,
      40402: WalnutAdminExceptionRouteNotFound,
      40600: WalnutAdminExceptionNotAcceptable,
      40601: WalnutAdminExceptionUserAgentOSNotAcceptable,
      40602: WalnutAdminExceptionUserAgentBrowserNotAcceptable,
      40603: WalnutAdminExceptionIPNotAcceptable,
      40604: WalnutAdminExceptionUserAgentNotAcceptable,
      40605: WalnutAdminExceptionDeviceNotAcceptable,
      40606: WalnutAdminExceptionDeviceLocked,
      40607: WalnutAdminExceptionDeviceBanned,
      40608: WalnutAdminExceptionBotDetected,
      40609: WalnutAdminExceptionSuspiciousRequest,
      40610: WalnutAdminExceptionBlackListPathDetected,
      40666: WalnutAdminExceptionRiskTooHigh,
      40667: WalnutAdminExceptionRiskUnavailable,
      40800: WalnutAdminExceptionRequestTimeout,
      42900: WalnutAdminExceptionTooManyRequests,
      42901: WalnutAdminExceptionTooManyRequestsRateLimited,
      50000: WalnutAdminExceptionInternalServerError,
      50001: WalnutAdminExceptionDatabaseError,
      50002: WalnutAdminExceptionCacheError,
      50003: WalnutAdminExceptionMQError,
      50300: WalnutAdminExceptionServiceUnavailable,
      50301: WalnutAdminExceptionEndPointUnavailable,
      50302: WalnutAdminExceptionServiceUnavailableDependencyDown,
      50303: WalnutAdminExceptionServiceUnavailableMaintenance,
      50400: WalnutAdminExceptionGatewayTimeout,
      50500: WalnutAdminExceptionHttpVersionNotSupported,
    }

    throw new (ErrorMap[code] as new () => Error)()
  }
}
