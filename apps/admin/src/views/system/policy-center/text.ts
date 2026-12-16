import type {
  IWalnutAdminPolicyCenterBoundaryClass,
  IWalnutAdminPolicyCenterMode,
  IWalnutAdminPolicyCenterRevisionKind,
  IWalnutAdminPolicyCenterValueSource,
} from '@walnut/contract'
import type { PolicyCenterTextKey } from './messages'
import type { PolicyCenterReadOnlyReason } from './policy-center'
import {
  PolicyCenterBoundaryClass,
  PolicyCenterMode,
  PolicyCenterRevisionKind,
  PolicyCenterValueSource,
} from '@walnut/contract'
import { useAppFallbackI18n } from '@/locales/fallback'
import { POLICY_CENTER_TEXTS } from './messages'

export type { PolicyCenterTextKey } from './messages'

/**
 * 策略中心页面文案：key 与中英文兜底集中在 `messages.ts`，翻译统一委托共享
 * `useAppFallbackI18n().tr`（seed 补齐 key 后优先走服务端语言包）。
 */
export function usePolicyCenterText() {
  const { tr: fallbackTr, locale } = useAppFallbackI18n()

  function tr(key: PolicyCenterTextKey, params?: Record<string, unknown>): string {
    const [i18nKey, zh_CN, en_US] = POLICY_CENTER_TEXTS[key]
    return fallbackTr(i18nKey, zh_CN, en_US, params)
  }

  function boundaryLabel(boundary: IWalnutAdminPolicyCenterBoundaryClass | string): string {
    switch (boundary) {
      case PolicyCenterBoundaryClass.INVARIANT:
        return tr('boundaryInvariant')
      case PolicyCenterBoundaryClass.BOUNDED_TUNABLE:
        return tr('boundaryBoundedTunable')
      case PolicyCenterBoundaryClass.TIME_BOUND_EXCEPTION:
        return tr('boundaryTimeBoundException')
      case PolicyCenterBoundaryClass.BOOTSTRAP_KILL_SWITCH:
        return tr('boundaryBootstrapKillSwitch')
      default:
        return String(boundary)
    }
  }

  function sourceLabel(source: IWalnutAdminPolicyCenterValueSource | string): string {
    switch (source) {
      case PolicyCenterValueSource.CLIENT_POLICY:
        return tr('sourceClientPolicy')
      case PolicyCenterValueSource.POLICY_CENTER:
        return tr('sourcePolicyCenter')
      case PolicyCenterValueSource.LEGACY_APP_SETTING:
        return tr('sourceLegacyAppSetting')
      case PolicyCenterValueSource.CONTRACT:
        return tr('sourceContract')
      case PolicyCenterValueSource.ENV:
        return tr('sourceEnv')
      case PolicyCenterValueSource.DEFAULT:
        return tr('sourceDefault')
      case PolicyCenterValueSource.INVALID:
        return tr('sourceInvalid')
      case PolicyCenterValueSource.READ_FAILED:
        return tr('sourceReadFailed')
      default:
        return tr('sourceUnknown')
    }
  }

  function modeLabel(mode: IWalnutAdminPolicyCenterMode | string): string {
    return mode === PolicyCenterMode.OBSERVE ? tr('modeObserve') : tr('modeEnforce')
  }

  function revisionKindLabel(kind: IWalnutAdminPolicyCenterRevisionKind | string): string {
    switch (kind) {
      case PolicyCenterRevisionKind.CLIENT_POLICY:
        return tr('revKindClientPolicy')
      case PolicyCenterRevisionKind.FAMILY_VALUE:
        return tr('revKindFamilyValue')
      case PolicyCenterRevisionKind.MODE:
        return tr('revKindMode')
      default:
        return String(kind)
    }
  }

  function readOnlyReasonLabel(reason: PolicyCenterReadOnlyReason | null | undefined): string {
    switch (reason) {
      case 'invariant':
        return tr('stateReadOnlyInvariant')
      case 'non-editable':
        return tr('stateReadOnlyNonEditable')
      case 'dedicated-endpoint':
        return tr('stateReadOnlyDedicated')
      case 'missing-descriptor':
        return tr('stateReadOnlyMissingDescriptor')
      default:
        return tr('stateReadOnly')
    }
  }

  function exceptionStatusLabel(active: boolean, expired: boolean): string {
    if (active && !expired) return tr('exceptionsStatusActive')
    return tr('exceptionsStatusExpired')
  }

  return {
    tr,
    locale,
    boundaryLabel,
    sourceLabel,
    modeLabel,
    revisionKindLabel,
    readOnlyReasonLabel,
    exceptionStatusLabel,
  }
}
