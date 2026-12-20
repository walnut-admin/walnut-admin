import type { IWalnutAdminSocketEventDataMap } from './socket'

import { describe, expect, it } from 'vitest'
import {
  AppLoggerLogType,
  WalnutAdminConstDecoratorLogAuthType,
  WalnutAdminConstDecoratorLogOperateAction,
  WalnutAdminConstDecoratorLogOperateType,
} from './audit'
import { WalnutAdminConstAppCacheType } from './cache'
import { ClientPolicySource } from './client'
import { WalnutAdminConstCookieKeys } from './cookie'
import { AES_GCM_WIRE, AppKeyTypeConst } from './crypto-wire'
import { DataScope } from './data-scope'
import {
  DESKTOP_APPROVE_SIGN_CONTEXT,
  DESKTOP_DEVICE_KEY_ALG,
  DESKTOP_DEVICE_KEY_STORAGE,
  DESKTOP_LOCAL_PORTS,
  DESKTOP_LOCAL_PROTOCOL,
  DESKTOP_SUMMARY_SIGN_ALG,
  DESKTOP_SUMMARY_SIGN_CONTEXT,
  DESKTOP_SUMMARY_VERSION,
  WalnutAdminDesktopIntentDecision,
  WalnutAdminDesktopLocalClient,
  WalnutAdminDesktopLocalPaths,
} from './desktop'
import { DictBooleanValueConst, DictTypeNameConst } from './dict'
import {
  AppKeyStatusConst,
  DeviceTypeConst,
  SysDeptStatusConst,
  SysDictDataTagTypeConst,
  SysEmployeeStatusConst,
  SysPostStatusConst,
  SysUserGenderConst,
} from './domain'
import { RequestHeaders, WalnutAdminConstAppHTTPMethods } from './http'
import { Locale } from './i18n'
import { BATCH_ID_SEPARATOR, UUID_PATTERN } from './id'
import {
  OpaqueClientError,
  OtpType,
  WalnutAdminConstSysUserIdentityPurpose,
  WalnutAdminConstSysUserIdentityType,
  WalnutAdminConstSysUserOAuthProvider,
} from './identity'
import * as contract from './index'
import { CacheKeyStrategy, MenuTernal, MenuType } from './menu'
import { WalnutAdminConstSysUserMfaType, WalnutAdminConstSysUserMfaWebauthnTransport } from './mfa'
import { FilterOpValues, SortOrderValues } from './pagination'
import { AppPermissions, SystemPermissions } from './permissions'
import {
  colorModeConst,
  CVDConst,
  fontSizeConst,
  fontSizeValues,
  layoutModeConst,
} from './preference'
import { WalnutAdminConstAppResponseCode } from './response-code'
import { Role, RoleMode } from './role'
import {
  AppRoutes,
  AuthRoutes,
  SecurityRoutes,
  SharedRoutes,
  SystemEndpointRoutes,
  SystemRoutes,
} from './routes'
import {
  WalnutAdminConstRiskDegradedReason,
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
  WalnutAdminConstVerifyMethod,
} from './security'
import {
  SESSION_KEY_CHALLENGE_ID_PATTERN,
  SESSION_KEY_CHALLENGE_PATTERN,
  WalnutAdminConstSessionKeyPurpose,
  WalnutAdminConstSessionKeyRecordState,
  WalnutAdminConstSessionKeyState,
} from './session-key'
import {
  WalnutAdminConstAppSettingForceQuitStrategy,
  WalnutAdminConstAppSettingScopeType,
  WalnutAdminConstAppSettingType,
} from './setting'
import {
  SESSION_KEY_POP_DOMAIN,
  SESSION_KEY_POP_FIELDS,
  SIGN_V3_ALG,
  SIGN_V3_CANONICAL_FIELDS,
  SIGN_V3_CANONICAL_PREFIX,
  SIGN_V3_CHALLENGE_TTL_MS,
  SIGN_V3_ENVELOPE_PATTERN,
  SIGN_V3_ENVELOPE_PREFIX,
  SIGN_V3_FUTURE_SKEW_MS,
  SIGN_V3_KID_BYTES,
  SIGN_V3_KID_PATTERN,
  SIGN_V3_KID_PREFIX,
  SIGN_V3_NONCE_PATTERN,
  SIGN_V3_NONCE_TTL_SECONDS,
  SIGN_V3_PAST_SKEW_MS,
  SIGN_V3_PREAUTH_CANONICAL_FIELDS,
  SIGN_V3_PREAUTH_CANONICAL_PREFIX,
  SIGN_V3_PREAUTH_ENVELOPE_PATTERN,
  SIGN_V3_PREAUTH_KID_PATTERN,
  SIGN_V3_PREAUTH_KID_PREFIX,
  SIGN_V3_PREAUTH_POP_DOMAIN,
  SIGN_V3_PREAUTH_POP_FIELDS,
  SIGN_V3_REGISTER_FRESH_MS,
  SIGN_V3_ROTATE_GRACE_MS,
  SIGN_V3_SHA256_HEX_PATTERN,
  SIGN_V3_SID_PATTERN,
  SIGN_V3_SIGNATURE_BYTES,
  SIGN_V3_SIGNATURE_PATTERN,
  SIGN_V3_VERSION,
  WalnutAdminConstSignV3Mode,
  WalnutAdminConstSignV3Reason,
  WalnutAdminConstSignVersionPreference,
} from './sign-v3'
import { WalnutAdminSocketEvents, WalnutAdminSocketRooms } from './socket'
import { WalnutAdminSseEvents } from './sse'
import { WalnutAdminConstAppTokenKey } from './token-key'
import { LockModeConst } from './user-lock'
import {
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
  VERIFY_CODE_LENGTH,
} from './validation'

/**
 * 契约快照测试 — @walnut/contract 是前后端共享的 API 契约。
 * 任何常量的意外变更都会在快照 diff 中暴露，提醒破坏性变更需要显式决策
 * （错误码数值、路由路径、wire format 常数均不可静默改动）。
 */
describe('contract snapshots', () => {
  it('public API surface stays stable', () => {
    expect(Object.keys(contract).sort()).toMatchSnapshot()
  })

  it('aes-gcm wire format constants never change silently', () => {
    expect(AES_GCM_WIRE).toMatchSnapshot()
  })

  it('app key types never change silently', () => {
    expect(AppKeyTypeConst).toMatchSnapshot()
  })

  it('response codes never change silently', () => {
    expect(WalnutAdminConstAppResponseCode).toMatchSnapshot()
  })

  // 管理面的来源是跨端 wire 词汇（admin UI 下轮按它渲染「继承 / env / 显式」），
  // 改一个字母就是前端分支失效 —— 由快照拦。
  it('client policy sources never change silently', () => {
    expect(ClientPolicySource).toMatchSnapshot()
  })

  it('roles never change silently', () => {
    expect(Role).toMatchSnapshot()
  })

  it('role modes never change silently', () => {
    expect(RoleMode).toMatchSnapshot()
  })

  it('data scope tiers never change silently', () => {
    expect(DataScope).toMatchSnapshot()
  })

  it('cookie keys never change silently', () => {
    expect(WalnutAdminConstCookieKeys).toMatchSnapshot()
  })

  it('request header names never change silently', () => {
    expect(RequestHeaders).toMatchSnapshot()
  })

  // 服务端 CORS allowHeader 由 Object.values(RequestHeaders) 生成；这两项是
  // mobile-app / miniapp 原生签名通道的头，缺了会在预检阶段被浏览器拒掉（F1）。
  it('native sign headers are part of RequestHeaders (CORS allowHeader derives from them)', () => {
    expect(RequestHeaders.SIGN_MODE).toBe('X-Sign-Mode')
    expect(RequestHeaders.SIGN_KEY_ID).toBe('X-Sign-Key-Id')
  })

  // ADR 0042：固定端口列表是 Web 探测 / 桌面绑定 / e2e 三处的同一份真源；
  // 路径与协议名是 wire 值，改一个字母就是「探测不到」或「不认识对方」。
  it('desktop discovery ports / paths / protocol never change silently', () => {
    expect({
      ports: DESKTOP_LOCAL_PORTS,
      paths: WalnutAdminDesktopLocalPaths,
      protocol: DESKTOP_LOCAL_PROTOCOL,
      client: WalnutAdminDesktopLocalClient,
    }).toMatchSnapshot()
  })

  // ADR 0042：summary 与设备批准签名是跨端字节级协议（服务端签、桌面端验），
  // 版本 / 算法 / 域分隔任一变化都必须显式决策。
  it('desktop signing vocabulary never changes silently', () => {
    expect({
      summaryVersion: DESKTOP_SUMMARY_VERSION,
      summarySignAlg: DESKTOP_SUMMARY_SIGN_ALG,
      summarySignContext: DESKTOP_SUMMARY_SIGN_CONTEXT,
      approveSignContext: DESKTOP_APPROVE_SIGN_CONTEXT,
      deviceKeyAlg: DESKTOP_DEVICE_KEY_ALG,
      deviceKeyStorage: DESKTOP_DEVICE_KEY_STORAGE,
      intentDecision: WalnutAdminDesktopIntentDecision,
    }).toMatchSnapshot()
  })

  it('http methods never change silently', () => {
    expect(WalnutAdminConstAppHTTPMethods).toMatchSnapshot()
  })

  it('identity / otp / opaque / oauth vocabulary never changes silently', () => {
    expect({
      WalnutAdminConstSysUserIdentityType,
      WalnutAdminConstSysUserIdentityPurpose,
      OtpType,
      OpaqueClientError,
      WalnutAdminConstSysUserOAuthProvider,
    }).toMatchSnapshot()
  })

  it('sensitive operation vocabulary never changes silently', () => {
    expect({
      WalnutAdminConstSecurityLevel,
      WalnutAdminConstSecuritySensitiveType,
      WalnutAdminConstVerifyMethod,
    }).toMatchSnapshot()
  })

  it('risk degraded reasons never change silently', () => {
    expect(WalnutAdminConstRiskDegradedReason).toMatchSnapshot()
  })

  // ADR 0055：v3 canonical / 信封 / kid / 时间窗 / PoP domain 是跨端字节级 wire 协议，
  // 任一值变化都必须显式决策（同时影响 server SignGuard 与四端 signer）。
  it('sign v3 protocol vocabulary never changes silently', () => {
    expect({
      version: SIGN_V3_VERSION,
      alg: SIGN_V3_ALG,
      envelopePrefix: SIGN_V3_ENVELOPE_PREFIX,
      canonicalPrefix: SIGN_V3_CANONICAL_PREFIX,
      canonicalFields: SIGN_V3_CANONICAL_FIELDS,
      kidPrefix: SIGN_V3_KID_PREFIX,
      kidBytes: SIGN_V3_KID_BYTES,
      signatureBytes: SIGN_V3_SIGNATURE_BYTES,
      kid: { source: SIGN_V3_KID_PATTERN.source, flags: SIGN_V3_KID_PATTERN.flags },
      signature: {
        source: SIGN_V3_SIGNATURE_PATTERN.source,
        flags: SIGN_V3_SIGNATURE_PATTERN.flags,
      },
      envelope: {
        source: SIGN_V3_ENVELOPE_PATTERN.source,
        flags: SIGN_V3_ENVELOPE_PATTERN.flags,
      },
      nonce: { source: SIGN_V3_NONCE_PATTERN.source, flags: SIGN_V3_NONCE_PATTERN.flags },
      sid: { source: SIGN_V3_SID_PATTERN.source, flags: SIGN_V3_SID_PATTERN.flags },
      sha256Hex: {
        source: SIGN_V3_SHA256_HEX_PATTERN.source,
        flags: SIGN_V3_SHA256_HEX_PATTERN.flags,
      },
      timing: {
        pastSkewMs: SIGN_V3_PAST_SKEW_MS,
        futureSkewMs: SIGN_V3_FUTURE_SKEW_MS,
        nonceTtlSeconds: SIGN_V3_NONCE_TTL_SECONDS,
        challengeTtlMs: SIGN_V3_CHALLENGE_TTL_MS,
        registerFreshMs: SIGN_V3_REGISTER_FRESH_MS,
        rotateGraceMs: SIGN_V3_ROTATE_GRACE_MS,
      },
      pop: { domain: SESSION_KEY_POP_DOMAIN, fields: SESSION_KEY_POP_FIELDS },
      preauth: {
        kidPrefix: SIGN_V3_PREAUTH_KID_PREFIX,
        kid: {
          source: SIGN_V3_PREAUTH_KID_PATTERN.source,
          flags: SIGN_V3_PREAUTH_KID_PATTERN.flags,
        },
        envelope: {
          source: SIGN_V3_PREAUTH_ENVELOPE_PATTERN.source,
          flags: SIGN_V3_PREAUTH_ENVELOPE_PATTERN.flags,
        },
        canonicalPrefix: SIGN_V3_PREAUTH_CANONICAL_PREFIX,
        canonicalFields: SIGN_V3_PREAUTH_CANONICAL_FIELDS,
        pop: {
          domain: SIGN_V3_PREAUTH_POP_DOMAIN,
          fields: SIGN_V3_PREAUTH_POP_FIELDS,
        },
      },
      modes: WalnutAdminConstSignV3Mode,
      preferences: WalnutAdminConstSignVersionPreference,
      reasons: WalnutAdminConstSignV3Reason,
      sessionKey: {
        purpose: WalnutAdminConstSessionKeyPurpose,
        state: WalnutAdminConstSessionKeyState,
        recordState: WalnutAdminConstSessionKeyRecordState,
        challengeId: {
          source: SESSION_KEY_CHALLENGE_ID_PATTERN.source,
          flags: SESSION_KEY_CHALLENGE_ID_PATTERN.flags,
        },
        challenge: {
          source: SESSION_KEY_CHALLENGE_PATTERN.source,
          flags: SESSION_KEY_CHALLENGE_PATTERN.flags,
        },
      },
    }).toMatchSnapshot()
  })

  it('audit log vocabulary never changes silently', () => {
    expect({
      WalnutAdminConstDecoratorLogAuthType,
      WalnutAdminConstDecoratorLogOperateAction,
      WalnutAdminConstDecoratorLogOperateType,
      AppLoggerLogType,
    }).toMatchSnapshot()
  })

  it('app setting type / scope never change silently', () => {
    expect({
      WalnutAdminConstAppSettingType,
      WalnutAdminConstAppSettingScopeType,
    }).toMatchSnapshot()
  })

  it('app cache types never change silently', () => {
    expect(WalnutAdminConstAppCacheType).toMatchSnapshot()
  })

  // C2 / C4：uuid 的语法判据与批量 id 分隔符是跨端 wire 值 —— 改一个字符就会让
  // 「前端判成 uuid、后端拒收」或 deleteMany 拆错项，由快照拦。
  it('uuid wire pattern and batch id separator never change silently', () => {
    expect({
      uuidPattern: { source: UUID_PATTERN.source, flags: UUID_PATTERN.flags },
      BATCH_ID_SEPARATOR,
    }).toMatchSnapshot()
  })

  // C7：字典类型名与布尔值协议是 admin 的 `dictType` 消费面 + seed 值的同一份真源。
  // 类型名改一个字母 = 列上永远取不到标签；'true'/'false' 是 wire 协议，不是 JS 布尔。
  it('dict type names and boolean value protocol never change silently', () => {
    expect({ DictTypeNameConst, DictBooleanValueConst }).toMatchSnapshot()
  })

  it('domain enum value sets never change silently', () => {
    expect({
      SysDeptStatusConst,
      SysPostStatusConst,
      SysEmployeeStatusConst,
      SysDictDataTagTypeConst,
      SysUserGenderConst,
      DeviceTypeConst,
      AppKeyStatusConst,
    }).toMatchSnapshot()
  })

  it('locale values never change silently', () => {
    expect(Locale).toMatchSnapshot()
  })

  it('menu enums never change silently', () => {
    expect({ CacheKeyStrategy, MenuTernal, MenuType }).toMatchSnapshot()
  })

  it('mfa methods and transports never change silently', () => {
    expect({
      WalnutAdminConstSysUserMfaType,
      WalnutAdminConstSysUserMfaWebauthnTransport,
    }).toMatchSnapshot()
  })

  it('user lock modes never change silently', () => {
    expect(LockModeConst).toMatchSnapshot()
  })

  it('preference value sets never change silently', () => {
    expect({
      fontSizeConst,
      fontSizeValues,
      colorModeConst,
      CVDConst,
      layoutModeConst,
    }).toMatchSnapshot()
  })

  it('force quit strategies never change silently', () => {
    expect(WalnutAdminConstAppSettingForceQuitStrategy).toMatchSnapshot()
  })

  it('sse event names never change silently', () => {
    expect(WalnutAdminSseEvents).toMatchSnapshot()
  })

  it('socket force quit payload carries a known strategy', () => {
    const payload: IWalnutAdminSocketEventDataMap['force:quit'] = {
      strategy: WalnutAdminConstAppSettingForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT,
    }
    expect(payload.strategy).toBe('FORCE_IMMEDIATE_SIGNOUT')
  })

  it('sort order values never change silently', () => {
    expect(SortOrderValues).toMatchSnapshot()
  })

  // -A：list 过滤算子白名单是**跨端 wire 词汇**（前后端同一份），
  // 改一个字母就是破坏性变更 —— 由快照拦。
  it('filter op values never change silently', () => {
    expect(FilterOpValues).toMatchSnapshot()
  })

  it('socket events and rooms never change silently', () => {
    expect({ WalnutAdminSocketEvents, WalnutAdminSocketRooms }).toMatchSnapshot()
  })

  it('token keys never change silently', () => {
    expect(WalnutAdminConstAppTokenKey).toMatchSnapshot()
  })

  // C3：权限码是**跨端行为契约** —— 改一个字母就是运行期 40105（菜单 seed / 角色授权
  // 都按字面量匹配）。值零变更的迁移由本快照 + tooling/scripts 的 `contract:permissions`
  // 双闸兜住（C12 从 server spec 迁入）。
  it('permission codes never change silently', () => {
    expect({ SystemPermissions, AppPermissions }).toMatchSnapshot()
  })

  it('api routes never change silently', () => {
    expect({
      AppRoutes,
      AuthRoutes,
      SecurityRoutes,
      SharedRoutes,
      SystemEndpointRoutes,
      SystemRoutes,
    }).toMatchSnapshot()
  })

  // C6：校验常量是 server 校验 / OpenAPI 文档 / admin 表单三处的同一份真源。
  // 任何数字变化都会同时放宽或收紧两端行为，必须显式决策（快照 diff 即提醒）。
  it('validation limits never change silently', () => {
    expect({
      MAX_PAGE_SIZE,
      DEFAULT_PAGE_SIZE,
      DEFAULT_PAGE,
      LOGIN_MIN_LENGTH,
      LOGIN_MAX_LENGTH,
      LOCK_PASSWORD_MIN_LENGTH,
      LOCK_PASSWORD_MAX_LENGTH,
      VERIFY_CODE_LENGTH,
      BACKUP_CODE_MAX_LENGTH,
      CLIENT_POLICY_MAX_SESSIONS_MIN,
      CLIENT_POLICY_MAX_SESSIONS_MAX,
      CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS,
      CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS,
      CLIENT_POLICY_REASON_MIN_LENGTH,
      CLIENT_POLICY_REASON_MAX_LENGTH,
      ROLE_DEPT_IDS_MAX_SIZE,
      DEVICE_IP_HISTORY_MAX_SIZE,
      GEO_LONGITUDE_MIN,
      GEO_LONGITUDE_MAX,
      GEO_LATITUDE_MIN,
      GEO_LATITUDE_MAX,
      GEO_COORDINATES_LENGTH,
      AREA_DEPTH_VALUES,
    }).toMatchSnapshot()
  })
})
