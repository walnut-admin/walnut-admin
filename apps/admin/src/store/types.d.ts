import type {
  SystemMenu,
  SystemMenuMeta,
  SystemUser,
  SystemUserLockStatus,
} from '@walnut/api-types'
import type { IFontSizeConst } from '@walnut/contract/preference'
import type { ValueOfAppConstTransitionName } from '@walnut/ui-motion/const/transition'
import type { Nullable, OptionDataItem, Recordable, TreeNodeItem } from 'easy-fns-ts'
import type {
  MessageReactive,
  NotificationPlacement,
  NotificationReactive,
  WatermarkProps,
} from 'naive-ui'
import type { CSSProperties, Ref } from 'vue'
import type { RouteMeta, RouteRecordNameGeneric } from 'vue-router'
import type { LoginFormModel } from '@/api/request'
import type { VerifyAuthOptions, VerifyAuthResult } from '@/components/Global/VerifyAuth/types'
import type {
  ValueOfAppConstBasicMode,
  ValueOfAppConstBreakpoint,
  ValueOfAppConstCollapseMode,
  ValueOfAppConstColorMode,
  ValueOfAppConstLayoutMode,
  ValueOfAppConstLocale,
  ValueOfAppConstTabAffixMode,
  ValueOfAppConstTabCloseMode,
  ValueOfAppConstTabStyleMode,
  ValueOfAppConstTabUtilsShowMode,
  ValueOfAppCVD,
} from '@/const'

export namespace IStoreApp {
  /**
   * App route state
   */
  export interface Route {
    whiteListPath: string[]
    /** 动态注册的认证流程路由名（锁屏 / MFA），登出/切角色时统一移除 */
    dynamicAuthRouteNames: string[]
  }

  /**
   * App adapter state
   */
  export interface Adapter {
    device: ValueOfAppConstBreakpoint
  }

  /**
   * App cached views state
   */
  export interface CachedViews {
    cachedViewNameList: RouteRecordNameGeneric[]
  }

  /**
   * App fingerprint state
   */
  export interface Fingerprint {
    fingerprint: Ref<Nullable<string>>
  }

  /**
   * App geo ip state
   */
  export interface GeoIP {
    deviceId: Ref<Nullable<string>>
    geoInfo: {
      countryCode: string
      longitude: number
      latitude: number
    }
  }

  /**
   * App secret key state
   */
  export interface Key {
    baiduAK?: string
    urlMaskingAesKey?: CryptoKey
  }

  /**
   * App locale state
   */
  export interface Locale {
    locale: Ref<Nullable<ValueOfAppConstLocale>>
    baseI18nKeyList: string[]
    langList: OptionDataItem[]
  }

  /**
   * Lock route info
   */
  export interface LockRoute {
    name?: string
    query?: Recordable
    params?: Recordable
  }

  /**
   * App lock state
   * 锁屏偏好是客户端本地状态：初始为默认值、尚未持有服务端行主键，故剔除 id
   */
  // 锁屏偏好是客户端本地状态：生成 LockStatus（服务端 SysUserLockPreferenceDTO）本身无 id，
  // 无需再 Omit —— loading/enable 是纯前端态
  export interface Lock extends Omit<SystemUserLockStatus, 'lockRoute'> {
    // 生成的 SysUserLockRouteType.query 是 { [key: string]: unknown }，喂不进 router.push 的
    // LocationQueryRaw；锁屏路由在本地态按前端 LockRoute（Recordable）契约收口
    lockRoute: LockRoute
    loading: boolean
    enable: boolean
  }

  /**
   * App menu state
   */
  export interface Menu {
    collapse: boolean
    showAside: boolean

    menus: TreeNodeItem<SystemMenu>[]
    keepAliveRouteNames: string[]
    indexMenuName?: string
  }

  /**
   * App naive ui message/notificaiton placement state
   */
  export interface Naive {
    notiMax: number
    msgMax: number
    notiPlacement: NotificationPlacement
    msgPlacement: NotificationPlacement
    notiContainerStyle: CSSProperties
    currentNotiInst: Nullable<NotificationReactive>
    currentMsgInst: Nullable<MessageReactive>
  }

  /**
   * App Security state
   */
  export interface Security {
    serverRsaPubKey: string
    signAesSecretKey: string
    signHKDFInfo: string
    sessionKey: Ref<Nullable<string>>
    /**
     * 登录时下发的 per-session 会话加密 key（与签名 `sessionKey` 用途分离）。
     * **只存内存**（不写 sessionStorage / localStorage / cookie / 日志）；登出清空、刷新页丢失。
     * OPAQUE 登录 = 客户端用 exportKey + AT sid 派生；其他登录方式 = 服务端登录响应返回。
     */
    sessionExportKey: string
  }

  /**
   * App setting retrieved from backend state
   */
  export interface SettingBackend {
    auth: Partial<{
      email: boolean
      phone: boolean
      qrcode: boolean
      deviceLogin: boolean
      gitee: boolean
      github: boolean
      google: boolean
      opaque: {
        enable: boolean
        register: boolean
        forget: boolean
      }
    }>
    frontend: Partial<{
      fullScreen: boolean
      search: boolean
      dark: boolean
      locale: boolean
    }>
  }

  /**
   * App tab state
   */
  export namespace Tab {
    export type Iframe = Pick<SystemMenu, 'name'> & Pick<SystemMenuMeta, 'cache' | 'url'>

    /**
     * @description app tab meta extend fields
     */
    export interface MetaExtend {
      /**
       * @description tab hover state, manually managed
       */
      _hovered?: boolean

      /**
       * @description whether confirmed leave already, used to fixed the `tab-close-self` and `route-guard` conflict with each other
       */
      _confirm_leave?: boolean

      /**
       * @description this is a hack for the changed title
       * first try to render this, normally undefined
       * then try to render title
       * used for dynamic tab title
       */
      _title?: string

      /**
       * @description _title scroll speed
       */
      _title_speed?: number

      /**
       * @description max length to scroll
       * default is 10
       */
      _title_maxLength?: number

      /**
       * @description this is a hack for the changed icon
       * first try to render this, normally undefined
       * then try to render icon
       * used for dynamic tab icon
       */
      _icon?: string

      /**
       * @description _icon animate type
       */
      _icon_animate?: boolean

      /**
       * @description _icon animate speed
       */
      _icon_animate_duration?: 1000 | 2000 | 3000 | 4000
    }

    export type Meta = RouteMeta & MetaExtend

    export interface Item {
      name: string
      path: string
      meta: Meta
      query?: Recordable
      params?: Recordable
    }

    export interface MetaExtendTitleOptions {
      timeout?: number
      speed?: number
      maxLength?: number
    }

    export interface MetaExtendIconOptions {
      timeout?: number
      animate?: boolean
      duration?: 1000 | 2000 | 3000 | 4000
    }

    export interface State {
      tabs: Item[]
      iframeList: Iframe[]
      visitedTabs: Map<string, string[]>
    }
  }
}

export namespace IStoreComp {
  /**
   * comp capjs token state
   */
  export interface CapJS {
    elementId: string
    loading: boolean
    inst: Nullable<ICapInst>
    show: boolean
    onSuccess: Nullable<(token: string) => Promise<void>>
  }

  /**
   * comp force quit state
   */
  export interface ForceQuit {
    show: Ref<Nullable<boolean>>
    quitButton: boolean
  }

  /**
   * comp verify auth state
   */
  export interface VerifyAuth {
    show: boolean
    options?: VerifyAuthOptions
    /**
     * 挂起的打开方（40119 接线）的 resolve：弹窗验证成功 / 用户取消时结清。
     * 不能进持久化（是函数），本 store 也刻意不持久化。
     */
    resolvePending: ((result: VerifyAuthResult) => void) | null
  }
}

export namespace IStoreUser {
  /**
   * User auth state
   */
  export interface Auth {
    loading?: boolean
    accessToken?: Ref<string | null>
    remember?: Ref<Partial<Omit<LoginFormModel, 'rememberMe'>> | null>
  }

  /**
   * User permission state
   */
  export interface Permission {
    permissions: string[]
  }

  /**
   * User preference state
   */
  export namespace Preference {
    export interface Basic {
      locale: ValueOfAppConstLocale
    }
    export interface Accessibility {
      /** 字号值集与 @walnut/contract/preference 的 fontSizeValues 同源（server IsEnum + DB CHECK） */
      fontSize: IFontSizeConst
      reducedMotion: boolean
      colorMode: ValueOfAppConstColorMode
      CVD: ValueOfAppCVD
    }
    export interface Theme {
      dark: boolean
    }
    export interface Layout {
      layoutMode: ValueOfAppConstLayoutMode
      layout: {
        header: {
          /**
           * @description Invert header colors
           * @default false
           */
          inverted: boolean
        }

        tabs: {
          /**
           * @description Invert tab colors
           * @default false
           */
          inverted: boolean

          /**
           * @description Show icon in tabs
           * @default true
           */
          showIcon: boolean

          /**
           * @description Tab style mode
           * @default card
           */
          styleMode: ValueOfAppConstTabStyleMode

          /**
           * @description Tab close behavior mode
           * @default all
           */
          closeMode: ValueOfAppConstTabCloseMode

          /**
           * @description Tab affix behavior mode
           * @default click
           */
          affixMode: ValueOfAppConstTabAffixMode
        }

        breadcrumb: {
          /**
           * @description Show icon in breadcrumb
           * @default false
           */
          showIcon: boolean

          /**
           * @description Show dropdown in breadcrumb items
           * @default true
           */
          showDropdown: boolean
        }

        menu: {
          /**
           * @description Invert menu colors
           * @default false
           */
          inverted: boolean

          /**
           * @description Menu collapse behavior mode
           * @default click
           */
          collapseMode: ValueOfAppConstCollapseMode
        }

        footer: {
          /**
           * @description Invert footer colors
           * @default false
           */
          inverted: boolean
        }
      }
    }

    export interface State {
      basic: Basic
      accessibility: Accessibility
      theme: Theme
      layout: Layout
    }
  }

  /**
   * User profile state
   */
  export interface Profile {
    profile: Partial<SystemUser>
  }

  /**
   * User scroll state
   */
  export interface Scroll {
    scrollEntries: Ref<[string, { top: number; left?: number }][] | null>
  }
}

export namespace IStoreSetting {
  /**
   * Pure front-end developer environment configuration
   * Contains development debugging, implementation details, configurations that may affect application stability
   */
  export interface Dev {
    themes: {
      light: {
        /**
         * @description Primary color for light theme
         */
        primaryColor: string

        /**
         * @description Info color for light theme
         */
        infoColor: string

        /**
         * @description Success color for light theme
         * @default #52c41a
         */
        successColor: string

        /**
         * @description Warning color for light theme
         */
        warningColor: string

        /**
         * @description Error color for light theme
         */
        errorColor: string

        /**
         * @description Body color for light theme
         */
        bodyColor: string

        /**
         * @description Inverted color for light theme
         */
        invertedColor: string
      }

      dark: {
        /**
         * @description Primary color for dark theme
         */
        primaryColor: string

        /**
         * @description Info color for dark theme
         */
        infoColor: string

        /**
         * @description Success color for dark theme
         */
        successColor: string

        /**
         * @description Warning color for dark theme
         */
        warningColor: string

        /**
         * @description Error color for dark theme
         */
        errorColor: string

        /**
         * @description Body color for dark theme
         */
        bodyColor: string

        /**
         * @description Inverted color for dark theme
         */
        invertedColor: string
      }
    }

    app: {
      /**
       * @description Keep Alive component, vue features
       * @default true
       */
      keepAlive: boolean

      /**
       * @description Content padding px
       * @default 4
       */
      contentPadding: number
    }

    logo: {
      /**
       * @description DOM element id
       * @default walnut-admin-logo
       */
      id: string

      /**
       * @description Development debugging visibility control
       * @default true
       */
      status: boolean

      /**
       * @description True => fixed positioning, false => normal flow
       * @default true
       */
      fixed: boolean

      /**
       * @description Transition animation name
       * @default slideLeft
       */
      transition: ValueOfAppConstTransitionName
    }

    header: {
      /**
       * @description DOM element id
       * @default walnut-admin-header
       */
      id: string

      /**
       * @description Development debugging visibility control
       * @default true
       */
      status: boolean

      /**
       * @description Whether header is fixed
       * @default true
       */
      fixed: boolean

      /**
       * @description Transition animation name
       * @default slideUp
       */
      transition: ValueOfAppConstTransitionName

      /**
       * @description Header height
       * @default 48
       */
      height: number

      /**
       * @description Show header when scrolling up (when not fixed)
       * @default false
       */
      scrollUpShow: boolean

      /**
       * @description Keep header visible on hover (when scrollUpShow is true)
       * @default false
       */
      liveOnHover: boolean
    }

    tabs: {
      /**
       * @description DOM element id
       * @default walnut-admin-tabs
       */
      id: string

      /**
       * @description Development debugging visibility control
       * @default true
       */
      status: boolean

      /**
       * @description True => fixed positioning, false => normal flow
       * @default true
       */
      fixed: boolean

      /**
       * @description Tab height
       * @default 36
       */
      height: number

      /**
       * @description Tab item width
       * @default 120
       */
      itemWidth: number

      /**
       * @description Transition animation name
       * @default slideUp
       */
      transition: ValueOfAppConstTransitionName

      /**
       * @description Whether to persist tab state
       * @default true
       * @deprecated wait for next version
       */
      persistent: boolean

      /**
       * @description Tab item transition animation
       * @default fadeDown
       */
      itemTransition: ValueOfAppConstTransitionName

      /**
       * @description Show tabs when scrolling up (when not fixed)
       * @default false
       */
      scrollUpShow: boolean

      /**
       * @description Keep tabs visible on hover (when scrollUpShow is true)
       * @default false
       */
      liveOnHover: boolean

      /**
       * @description Tab aside utils visibility
       * @default true
       */
      showUtils: boolean

      /**
       * @description Tab aside utils display mode
       * @default overflow
       */
      utilsMode: ValueOfAppConstTabUtilsShowMode

      /**
       * @description Tab context menu visibility
       * @default true
       */
      contextMenu: boolean

      /**
       * @description Tab sortable
       * @default true
       */
      sortable: boolean
    }

    breadcrumb: {
      /**
       * @description DOM element id
       * @default walnut-admin-breadcrumb
       */
      id: string

      /**
       * @description Development debugging visibility control
       * @default true
       */
      status: boolean

      /**
       * @description Transition animation name
       * @default fadeDown
       */
      transition: ValueOfAppConstTransitionName

      /**
       * @description Breadcrumb custom separator
       * @default >
       */
      separator: string
    }

    menu: {
      /**
       * @description DOM element id
       * @default walnut-admin-menu
       */
      id: string

      /**
       * @description Development debugging visibility control
       * @default true
       */
      status: boolean

      /**
       * @description Transition animation name
       * @default slideLeft
       */
      transition: ValueOfAppConstTransitionName

      /**
       * @description Menu item indentation pixels
       * @default 16
       */
      indent: number

      /**
       * @description When app layout is `left-menu`, menu width
       * @default 240
       */
      width: number

      /**
       * @description Menu icon size
       * @default 24
       */
      iconSize: number

      /**
       * @description Show collapse button
       * @default true
       */
      collapseStatus: boolean

      /**
       * @description Menu collapsed icon size
       * @default 20
       */
      collapsedIconSize: number

      /**
       * @description When app layout is `left-menu`, menu collapsed width
       * @default 64
       */
      collapsedWidth: number

      /**
       * @description Enable accordion mode for menu
       * @default true
       */
      accordion: boolean
    }

    footer: {
      /**
       * @description DOM element id
       * @default walnut-admin-footer
       */
      id: string

      /**
       * @description Development debugging visibility control
       * @default true
       */
      status: boolean

      /**
       * @description True => fixed positioning, false => normal flow
       * @default true
       */
      fixed: boolean

      /**
       * @description Transition animation name
       * @default slideDown
       */
      transition: ValueOfAppConstTransitionName

      /**
       * @description Footer height
       * @default 28
       */
      height: number

      /**
       * @description Custom footer content
       * @default Copyright © 2020-present Walnut Admin. All Rights Reserved.
       */
      content: string
    }
  }

  export interface Scope {
    initialized: boolean

    maskUrl: {
      /**
       * @description Whether to mask the URL or not
       * @default true
       */
      status: boolean

      mode: ValueOfAppConstBasicMode

      value: boolean
    }

    hijackRefresh: {
      /**
       * @description Whether to hijack the refresh action and use redirect to refresh the current route
       * @default true
       */
      status: boolean

      mode: ValueOfAppConstBasicMode

      value: boolean
    }

    watermark: {
      /**
       * @description Whether to show watermark on use or not
       * @default true
       */
      status: boolean

      mode: ValueOfAppConstBasicMode

      value: WatermarkProps
    }

    transition: {
      /**
       * @description Whether to show transition animation or not
       * @default true
       */
      status: boolean

      mode: ValueOfAppConstBasicMode

      value: ValueOfAppConstTransitionName
    }
  }
}
