// Selective barrel exports — @walnut/contract public API
// See ADR 0013 for barrel export policy

// ADR-0017 additions — shared constants previously duplicated across frontend/backend

export type {
  IWalnutAdminAppAuthCapabilities,
  IWalnutAdminAppAuthChannelCapability,
  IWalnutAdminAuthCapabilities,
  IWalnutAdminAuthCapabilitiesOAuthProviders,
} from './app-auth'

export {
  AppLoggerLogType,
  type AppLoggerLogTypeType,
  type IWalnutAdminConstDecoratorLogAuthType,
  type IWalnutAdminConstDecoratorLogOperateAction,
  type IWalnutAdminConstDecoratorLogOperateType,
  WalnutAdminConstDecoratorLogAuthType,
  WalnutAdminConstDecoratorLogOperateAction,
  WalnutAdminConstDecoratorLogOperateType,
} from './audit'

export {
  assertCarrierAllowsRealm,
  assertChannelAllowsRealm,
  CARRIER_REALM_CEILING,
  carrierSupportsCap,
  carrierSupportsCapability,
  CLIENT_CAPABILITIES,
  ClientType,
  ClientTypeBodyField,
  ClientTypeHeader,
  ClientTypeList,
  DefaultClientType,
  DefaultRealm,
  getCarrierCapabilities,
  getDefaultAllowedLoginChannels,
  isBrowserCapability,
  isChannelAllowedForRealm,
  isChannelAllowedOnCarrier,
  isNativeCapability,
  isValidAllowedLoginChannels,
  isWalnutAdminClientType,
  isWalnutAdminLoginChannel,
  isWalnutAdminRealm,
  type IWalnutAdminCarrierCapabilities,
  type IWalnutAdminCarrierCapabilityKey,
  type IWalnutAdminChannelRegistrationPolicy,
  type IWalnutAdminClientType,
  type IWalnutAdminLoginChannel,
  type IWalnutAdminLoginChannelPolicy,
  type IWalnutAdminQrConfirmDecision,
  type IWalnutAdminQrConfirmReason,
  type IWalnutAdminQrTargetRealm,
  type IWalnutAdminRealm,
  type IWalnutAdminRealmGate,
  type IWalnutAdminRealmPolicy,
  type IWalnutAdminRealmPolicyFailureMode,
  type IWalnutAdminRealmSecurityFloor,
  type IWalnutAdminRefreshTokenTransport,
  type IWalnutAdminRegistrationPolicy,
  type IWalnutAdminRegistrationPolicyDecision,
  LOGIN_CHANNEL_ALLOWED_REALMS,
  LOGIN_CHANNEL_POLICY,
  LoginChannel,
  QR_CONFIRM_MATRIX,
  Realm,
  REALM_POLICY,
  RealmList,
  RealmPolicyFailureMode,
  REGISTRATION_POLICY,
  resolveAllowedLoginChannelsForClient,
  resolveChannelRegistration,
  resolveQrConfirmation,
  WalnutAdminRealmNotAllowedError,
} from './auth-policy'

export { type IWalnutAdminConstAppCacheType, WalnutAdminConstAppCacheType } from './cache'

export {
  CLIENT_PROFILES,
  ClientPolicyOnNewLogin,
  ClientPolicyReplaceScope,
  ClientPolicySource,
  createDefaultClientPolicy,
  DefaultAbsoluteTtlSeconds,
  getClientProfile,
  getRealmByClientType,
  getRegistrationRealm,
  isBrowserClientType,
  type IWalnutAdminClientPolicy,
  type IWalnutAdminClientPolicyAdminView,
  type IWalnutAdminClientPolicyFieldSources,
  type IWalnutAdminClientPolicyOnNewLogin,
  type IWalnutAdminClientPolicyReplaceScope,
  type IWalnutAdminClientPolicySource,
  type IWalnutAdminClientProfile,
  REALM_SECURITY_FLOOR,
} from './client'

export {
  WalnutAdminConstAuthHeaderKeys,
  WalnutAdminConstCookieKeys,
  WalnutAdminConstRefreshTokenBodyField,
} from './cookie'

export {
  AES_GCM_WIRE,
  AppKeyTypeConst,
  type AppKeyTypeConstType,
  type CipherEnvelope,
  type CipherResponseEnvelope,
} from './crypto-wire'

export { DataScope, type DataScopeKey, type DataScopeType } from './data-scope'

export {
  DESKTOP_APPROVE_SIGN_CONTEXT,
  DESKTOP_DEVICE_KEY_ALG,
  DESKTOP_DEVICE_KEY_STORAGE,
  DESKTOP_LOCAL_PORTS,
  DESKTOP_LOCAL_PROTOCOL,
  DESKTOP_SUMMARY_SIGN_ALG,
  DESKTOP_SUMMARY_SIGN_CONTEXT,
  DESKTOP_SUMMARY_VERSION,
  type IWalnutAdminDesktopApprovePayload,
  type IWalnutAdminDesktopHello,
  type IWalnutAdminDesktopIntentAccepted,
  type IWalnutAdminDesktopIntentDecision,
  type IWalnutAdminDesktopIntentRequest,
  type IWalnutAdminDesktopLocalPath,
  type IWalnutAdminDesktopLocalPort,
  type IWalnutAdminDesktopLoopbackDegradedReason,
  type IWalnutAdminDesktopLoopbackMode,
  type IWalnutAdminDesktopLoopbackStatus,
  type IWalnutAdminDesktopPortAttempt,
  type IWalnutAdminDesktopPortAttemptOutcome,
  type IWalnutAdminDesktopSummary,
  type IWalnutAdminDesktopSummaryPayload,
  WalnutAdminDesktopIntentDecision,
  WalnutAdminDesktopLocalClient,
  WalnutAdminDesktopLocalPaths,
} from './desktop'

// ADR 0056：Device ID 形态判据跨端唯一真源（server / device-identity-sdk / 三端 adapter 共用）。
export { DEVICE_ID_PATTERN, isValidDeviceId, WALNUT_DEVICE_ID_PREFIX } from './device'

export {
  DictBooleanValueConst,
  type DictBooleanValueConstType,
  DictTypeNameConst,
  type DictTypeNameConstType,
} from './dict'

export {
  AppKeyStatusConst,
  type AppKeyStatusConstType,
  DeviceTypeConst,
  type IDeviceTypeConst,
  type ISysDeptStatus,
  type ISysEmployeeStatus,
  type ISysPostStatus,
  type IWalnutAdminSharedUserAgent,
  SysDeptStatusConst,
  SysDictDataTagTypeConst,
  type SysDictDataTagTypeConstType,
  SysEmployeeStatusConst,
  SysPostStatusConst,
  SysUserGenderConst,
  type SysUserGenderConstType,
} from './domain'

export {
  type IWalnutAdminConstAppHTTPMethods,
  RequestHeaders,
  WalnutAdminConstAppHTTPMethods,
} from './http'

export { Locale, type LocaleType } from './i18n'

export { BATCH_ID_SEPARATOR, isUuid, UUID_PATTERN } from './id'

export {
  type IOpaqueClientError,
  type IOpaqueIdentifierType,
  type IOtpType,
  type IWalnutAdminConstSysUserIdentityPurpose,
  type IWalnutAdminConstSysUserIdentityType,
  type IWalnutAdminConstSysUserOAuthProvider,
  type IWalnutAdminOpaqueLoginStartRequest,
  type IWalnutAdminOpaqueLoginStartResponse,
  type IWalnutAdminOpaquePasswordStatus,
  type IWalnutAdminOpaqueUserStatusResponse,
  type IWalnutAdminPasswordStrengthCheckRequest,
  type IWalnutAdminPasswordStrengthCheckResponse,
  type IWalnutAdminPasswordStrengthEntry,
  OPAQUE_IDENTITY_FORMAT,
  OpaqueClientError,
  OpaqueIdentifierType,
  OtpType,
  WalnutAdminConstSysUserIdentityPurpose,
  WalnutAdminConstSysUserIdentityType,
  WalnutAdminConstSysUserOAuthProvider,
} from './identity'

export { CacheKeyStrategy, MenuTernal, MenuType } from './menu'
export type { IWalnutAdminMenuMeta } from './menu'

export {
  type IWalnutAdminConstSysUserMfaType,
  type IWalnutAdminConstSysUserMfaWebauthnTransport,
  WalnutAdminConstSysUserMfaType,
  WalnutAdminConstSysUserMfaWebauthnTransport,
} from './mfa'

export {
  type BaseFilterParams,
  type BaseListParams,
  type BaseListResponse,
  type BasePageParams,
  type BaseSortParams,
  type FilterOp,
  FilterOpValues,
  type FilterParam,
  type IWalnutTableListState,
  type SortOrder,
  SortOrderValues,
  type SortParam,
} from './pagination'

export {
  isWalnutAdminRootActor,
  isWalnutAdminVisitorReadOnlyPermission,
  type IWalnutAdminPermissionGrant,
  type IWalnutAdminPermissionMatchMode,
  type IWalnutAdminPermissionRequirement,
  matchesWalnutAdminPermission,
  matchesWalnutAdminPermissionList,
  matchesWalnutAdminPermissionRequirement,
  WalnutAdminConstVisitorReadOnlyPermissionSuffixes,
} from './permission-match'

export {
  type AppPermission,
  AppPermissions,
  type Permission,
  type SystemPermission,
  SystemPermissions,
} from './permissions'

export {
  type IWalnutAdminPolicyCenterBoundaryClass,
  type IWalnutAdminPolicyCenterCatalog,
  type IWalnutAdminPolicyCenterDescriptor,
  type IWalnutAdminPolicyCenterEffectiveItem,
  type IWalnutAdminPolicyCenterEffectiveResponse,
  type IWalnutAdminPolicyCenterMode,
  type IWalnutAdminPolicyCenterObserveStrategy,
  type IWalnutAdminPolicyCenterRevisionKind,
  type IWalnutAdminPolicyCenterScope,
  type IWalnutAdminPolicyCenterValueSource,
  type IWalnutAdminPolicyExceptionItem,
  type IWalnutAdminPolicyExceptionResponse,
  type IWalnutAdminPolicyModeView,
  type IWalnutAdminPolicyRevision,
  type IWalnutAdminPolicyRevisionDiff,
  type IWalnutAdminPolicyRevisionListResponse,
  type IWalnutAdminPolicyRevisionView,
  type IWalnutAdminPolicySimulationResponse,
  type IWalnutAdminPolicySimulationSample,
  type IWalnutAdminPolicySimulationSummary,
  PolicyCenterBoundaryClass,
  PolicyCenterMode,
  PolicyCenterObserveStrategy,
  PolicyCenterRevisionKind,
  PolicyCenterValueSource,
} from './policy-center'

export {
  colorModeConst,
  CVDConst,
  fontSizeConst,
  fontSizeValues,
  type IColorModeConst,
  type ICVDConst,
  type IFontSizeConst,
  type ILayoutModeConst,
  layoutModeConst,
} from './preference'

export { type ResponseBase } from './response'

export {
  type IWalnutAdminConstAppResponseCode,
  WalnutAdminConstAppResponseCode,
} from './response-code'

export {
  buildResponseSignRawV3,
  findResponseSignDeviceRule,
  findResponseSignRule,
  isResponseSignAnonymousRequired,
  isResponseSignRequired,
  isResponseSignSignFreeRequired,
  normalizeResponseSignMethod,
  normalizeResponseSignPath,
  RESPONSE_SIGN_ACCEPT_HEADER_VERSION,
  RESPONSE_SIGN_ANONYMOUS_WHITELIST,
  RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX,
  RESPONSE_SIGN_HKDF_INFO_PREFIX,
  RESPONSE_SIGN_RAW_PREFIX,
  RESPONSE_SIGN_SIGN_FREE_WHITELIST,
  RESPONSE_SIGN_V3_RAW_PREFIX,
  RESPONSE_SIGN_V3_VERSION,
  RESPONSE_SIGN_VERSION,
  RESPONSE_SIGN_WHITELIST,
  ResponseHeaders,
  type ResponseSignRawV3Input,
  type ResponseSignWhitelistRule,
} from './response-sign'

export { Role, RoleMode, type RoleModeType, type RoleType } from './role'

export {
  AppRoutes,
  AuthRoutes,
  SecurityRoutes,
  SharedRoutes,
  SystemEndpointRoutes,
  SystemRoutes,
} from './routes'

export {
  type IWalnutAdminConstRiskDegradedReason,
  type IWalnutAdminConstSecurityLevel,
  type IWalnutAdminConstSecuritySensitiveType,
  type IWalnutAdminConstVerifyMethod,
  WalnutAdminConstRiskDegradedReason,
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
  WalnutAdminConstVerifyMethod,
} from './security'

export type { SessionEndReason } from './session-end'

export {
  type IWalnutAdminConstSessionKeyPurpose,
  type IWalnutAdminConstSessionKeyRecordState,
  type IWalnutAdminConstSessionKeyState,
  SESSION_KEY_CHALLENGE_ID_PATTERN,
  SESSION_KEY_CHALLENGE_ID_PREFIX,
  SESSION_KEY_CHALLENGE_PATTERN,
  WalnutAdminConstSessionKeyPurpose,
  WalnutAdminConstSessionKeyRecordState,
  WalnutAdminConstSessionKeyState,
} from './session-key'

export {
  type IWalnutAdminConstAppSettingForceQuit,
  type IWalnutAdminConstAppSettingForceQuitStrategy,
  type IWalnutAdminConstAppSettingScopeType,
  type IWalnutAdminConstAppSettingType,
  WalnutAdminConstAppSettingForceQuitStrategy,
  WalnutAdminConstAppSettingScopeType,
  WalnutAdminConstAppSettingType,
} from './setting'

export {
  isWalnutAdminSignV3Mode,
  type IWalnutAdminConstSignV3Mode,
  type IWalnutAdminConstSignV3Reason,
  type IWalnutAdminConstSignVersionPreference,
  type IWalnutAdminSessionKeyPopField,
  type IWalnutAdminSignV3Alg,
  type IWalnutAdminSignV3CanonicalField,
  type IWalnutAdminSignV3PreAuthCanonicalField,
  type IWalnutAdminSignV3PreAuthPopField,
  type IWalnutAdminSignVersion,
  type IWalnutAdminSignVersionsCapability,
  resolveSignV3Capabilities,
  SESSION_KEY_POP_DOMAIN,
  SESSION_KEY_POP_FIELDS,
  SIGN_V3_ALG,
  SIGN_V3_BODY_SHA256_PATTERN,
  SIGN_V3_CANONICAL_FIELDS,
  SIGN_V3_CANONICAL_PREFIX,
  SIGN_V3_CHALLENGE_TTL_MS,
  SIGN_V3_ENVELOPE_PATTERN,
  SIGN_V3_ENVELOPE_PREFIX,
  SIGN_V3_ENVELOPE_REGEX,
  SIGN_V3_FUTURE_SKEW_MS,
  SIGN_V3_KID_BYTES,
  SIGN_V3_KID_PATTERN,
  SIGN_V3_KID_PREFIX,
  SIGN_V3_KID_REGEX,
  SIGN_V3_NONCE_PATTERN,
  SIGN_V3_NONCE_REGEX,
  SIGN_V3_NONCE_TTL_SECONDS,
  SIGN_V3_PAST_SKEW_MS,
  SIGN_V3_PREAUTH_CANONICAL_FIELDS,
  SIGN_V3_PREAUTH_CANONICAL_PREFIX,
  SIGN_V3_PREAUTH_ENVELOPE_PATTERN,
  SIGN_V3_PREAUTH_ENVELOPE_REGEX,
  SIGN_V3_PREAUTH_KID_PATTERN,
  SIGN_V3_PREAUTH_KID_PREFIX,
  SIGN_V3_PREAUTH_KID_REGEX,
  SIGN_V3_PREAUTH_POP_DOMAIN,
  SIGN_V3_PREAUTH_POP_FIELDS,
  SIGN_V3_REGISTER_FRESH_MS,
  SIGN_V3_ROTATE_GRACE_MS,
  SIGN_V3_SHA256_HEX_PATTERN,
  SIGN_V3_SID_PATTERN,
  SIGN_V3_SID_REGEX,
  SIGN_V3_SIGNATURE_BYTES,
  SIGN_V3_SIGNATURE_PATTERN,
  SIGN_V3_SIGNATURE_REGEX,
  SIGN_V3_VERSION,
  WalnutAdminConstSignV3Mode,
  WalnutAdminConstSignV3Reason,
  WalnutAdminConstSignVersionPreference,
} from './sign-v3'
export {
  type IWalnutAdminSocketEventDataMap,
  type IWalnutAdminSocketEvents,
  WalnutAdminSocketEvents,
  WalnutAdminSocketRooms,
} from './socket'
export {
  type IWalnutAdminSseClientData,
  type IWalnutAdminSseEvents,
  type IWalnutAdminSseOAuthPayload,
  WalnutAdminSseEvents,
} from './sse'
export {
  type IWalnutAdminAccessTokenPayload,
  type IWalnutAdminIssuedAccessTokenPayload,
  type IWalnutAdminRefreshTokenPayload,
  type IWalnutAdminTokenUser,
} from './token'

export { WalnutAdminConstAppTokenKey } from './token-key'

export { type ILockModeConst, LockModeConst } from './user-lock'

export {
  AREA_DEPTH_VALUES,
  BACKUP_CODE_MAX_LENGTH,
  CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS,
  CLIENT_POLICY_MAX_SESSIONS_MAX,
  CLIENT_POLICY_MAX_SESSIONS_MIN,
  CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS,
  CLIENT_POLICY_REASON_MAX_LENGTH,
  CLIENT_POLICY_REASON_MIN_LENGTH,
  DEFAULT_PAGE,
  DEFAULT_PAGE_SIZE,
  DEVICE_IP_HISTORY_MAX_SIZE,
  GEO_COORDINATES_LENGTH,
  GEO_LATITUDE_MAX,
  GEO_LATITUDE_MIN,
  GEO_LONGITUDE_MAX,
  GEO_LONGITUDE_MIN,
  LOCK_PASSWORD_MAX_LENGTH,
  LOCK_PASSWORD_MIN_LENGTH,
  LOGIN_MAX_LENGTH,
  LOGIN_MIN_LENGTH,
  MAX_PAGE_SIZE,
  ROLE_DEPT_IDS_MAX_SIZE,
  USER_AGE_MAX,
  USER_AGE_MIN,
  USER_AVATAR_MAX_LENGTH,
  USER_DESCRIPTION_MAX_LENGTH,
  USER_NICKNAME_MAX_LENGTH,
  VERIFY_CODE_LENGTH,
} from './validation'
