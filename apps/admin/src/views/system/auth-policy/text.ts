import type {
  IWalnutAdminClientPolicyOnNewLogin,
  IWalnutAdminClientPolicyReplaceScope,
  IWalnutAdminClientPolicySource,
  IWalnutAdminClientType,
  IWalnutAdminLoginChannel,
  IWalnutAdminRealm,
} from '@walnut/contract'
import type { PolicyTextKey } from './messages'
import {
  ClientPolicyOnNewLogin,
  ClientPolicyReplaceScope,
  ClientType,
  LoginChannel,
  Realm,
} from '@walnut/contract'
import { useAppFallbackI18n } from '@/locales/fallback'
import { POLICY_TEXTS } from './messages'

export type { PolicyTextKey } from './messages'

/**
 * 认证策略页面文案：key 与中英文兜底集中在 `messages.ts`，翻译统一委托共享
 * `useAppFallbackI18n().tr`（seed 补齐 key 后优先走服务端语言包）。
 */
export function usePolicyText() {
  const { tr: fallbackTr, locale } = useAppFallbackI18n()

  function tr(key: PolicyTextKey, params?: Record<string, unknown>): string {
    const [i18nKey, zh_CN, en_US] = POLICY_TEXTS[key]
    return fallbackTr(i18nKey, zh_CN, en_US, params)
  }

  function sourceLabel(source: IWalnutAdminClientPolicySource): string {
    switch (source) {
      case 'row':
        return tr('sourceRow')
      case 'env':
        return tr('sourceEnv')
      case 'invalid':
        return tr('sourceInvalid')
      default:
        return tr('sourceDefault')
    }
  }

  function yesNo(value: boolean): string {
    return value ? tr('yes') : tr('no')
  }

  function statusLabel(value: boolean): string {
    return value ? tr('enabled') : tr('disabled')
  }

  function realmLabel(realm: IWalnutAdminRealm): string {
    return realm === Realm.APP ? tr('realmApp') : tr('realmAdmin')
  }

  function clientTypeLabel(clientType: IWalnutAdminClientType): string {
    switch (clientType) {
      case ClientType.ADMIN_DESKTOP:
        return tr('clientTypeAdminDesktop')
      case ClientType.MINIAPP:
        return tr('clientTypeMiniapp')
      case ClientType.MOBILE_APP:
        return tr('clientTypeMobileApp')
      case ClientType.ADMIN_WEB:
      default:
        return tr('clientTypeAdminWeb')
    }
  }

  function onNewLoginLabel(value: IWalnutAdminClientPolicyOnNewLogin): string {
    switch (value) {
      case ClientPolicyOnNewLogin.REPLACE:
        return tr('onNewLoginReplace')
      case ClientPolicyOnNewLogin.ALLOW:
        return tr('onNewLoginAllow')
      case ClientPolicyOnNewLogin.REJECT:
      default:
        return tr('onNewLoginReject')
    }
  }

  function replaceScopeLabel(value: IWalnutAdminClientPolicyReplaceScope): string {
    return value === ClientPolicyReplaceScope.ALL_CLIENTS
      ? tr('replaceScopeAllClients')
      : tr('replaceScopeSameClient')
  }

  function channelLabel(channel: IWalnutAdminLoginChannel): string {
    switch (channel) {
      case LoginChannel.OTP:
        return tr('channelOtp')
      case LoginChannel.OPAQUE:
        return tr('channelOpaque')
      case LoginChannel.APP_PASSWORD:
        return tr('channelAppPassword')
      case LoginChannel.WECHAT:
        return tr('channelWechat')
      case LoginChannel.OAUTH:
        return tr('channelOauth')
      case LoginChannel.QR:
        return tr('channelQr')
      default:
        return channel
    }
  }

  function loginChannelsLabel(channels: readonly IWalnutAdminLoginChannel[]): string {
    if (channels.length === 0) return tr('channelsEmpty')
    return channels.map((channel) => channelLabel(channel)).join(' / ')
  }

  return {
    tr,
    locale,
    sourceLabel,
    yesNo,
    statusLabel,
    realmLabel,
    clientTypeLabel,
    onNewLoginLabel,
    replaceScopeLabel,
    channelLabel,
    loginChannelsLabel,
  }
}
