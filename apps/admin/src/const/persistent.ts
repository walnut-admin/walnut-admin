import type { ValueOf } from 'easy-fns-ts'
import { WALNUT_UI_COUNTDOWN_STORAGE_KEY } from '@walnut/ui-composite/const/persistent'

export const AppConstPersistKey = {
  /**
   * **legacy 待清理键**：AT 已改为内存态，不再写入任何持久化存储。只保留给启动时的
   * `removeStorageItemsContaining(localStorage, …)` 清理旧值，以及 arch drift spec 的判据。
   */
  ACCESS_TOKEN: 'ACCESS_TOKEN',
  REMEMBER: 'REMEMBER',

  /** 是否存在可恢复的登录会话（布尔标记，非凭据；详见 `store/modules/user/session-marker.ts`） */
  HAS_SESSION: 'HAS_SESSION',

  DARK_MODE: 'DARK_MODE',

  LOCALE: 'LOCALE',
  CAPJS_TOKEN: 'CAPJS_TOKEN',
  FORCE_QUIT_SHOW: 'FORCE_QUIT_SHOW',

  TABS: 'TABS',

  SCROLL: 'SCROLL',

  // finger print
  FINGERPRINT: 'FINGERPRINT',

  // signature
  RSA_PRIVATE_KEY: 'RSA_PRIVATE_KEY',
  RSA_PUBLIC_KEY: 'RSA_PUBLIC_KEY',
  SIGN_AES_KEY: 'SIGN_AES_KEY',
  AUTH_SESSION_KEY: 'AUTH_SESSION_KEY',

  // geo ip info
  GEO_IP_DEVICE_ID: 'GEO_IP_DEVICE_ID',
  GEO_IP_GEO_INFO: 'GEO_IP_GEO_INFO',

  // count down
  COUNTDOWN: WALNUT_UI_COUNTDOWN_STORAGE_KEY,
} as const

export const AppConstStorageType = {
  LOCAL_STORAGE: 'localStorage',
  SESSION_STORAGE: 'sessionStorage',
  COOKIES: 'cookies',
} as const

export type ValueOfAppConstPersistKey = ValueOf<typeof AppConstPersistKey>
export type ValueOfAppConstStorageType = ValueOf<typeof AppConstStorageType>
