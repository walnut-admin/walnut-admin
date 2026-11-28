import type { RouteLocationNormalizedLoaded } from 'vue-router'
import type { ValueOfAppConstTabDeleteType } from '@/const/tab'
import type { IStoreApp } from '@/store/types'
import { useTimeoutFn } from '@vueuse/core'
import { cloneDeep, merge } from 'lodash-es'
import { defineStore } from 'pinia'
import { getCurrentInstance } from 'vue'
import { AppConstSymbolKey } from '@/const/symbol'
import { AppConstTabDeleteType } from '@/const/tab'
import { useAppConfirm } from '@/hooks/component/useConfirm'
import { AppI18n } from '@/locales/index'
import { AppRouter, useAppRouterPush } from '@/router/index'
import { useAppStoreMenu } from '@/store/modules/app/app-menu'
import { StoreKeys, tabBlackListName } from '../../constant'
import { store } from '../../pinia'

/**
 * below two only work for `timeout` title and icon
 */
const _title_map_ = new Map()
const _icon_map_ = new Map()

const useAppStoreTabInside = defineStore(StoreKeys.APP_TAB, {
  state: (): IStoreApp.Tab.State => ({
    tabs: [],
    iframeList: [],
    visitedTabs: new Map(),
  }),

  getters: {
    /**
     * @description index of the tab matching the current route
     *
     * `undefined`（而不是 `-1`）表示「当前路由没有对应的标签页」（启动首帧、`tabBlackListName`
     * 里的重定向/404 页）。哨兵值 `-1` 一旦被当成下标用（`tabs[-1]`）就是 `undefined.name`
     * 的运行时错误，所以这里在类型上就把「无索引」表达出来。
     */
    getCurrentIndex(state): number | undefined {
      const index = state.tabs.findIndex((i) => AppRouter.currentRoute.value.name === i.name)

      return index === -1 ? undefined : index
    },

    /**
     * @description tab matching the current route, `undefined` when there is none
     */
    getCurrentTab(state): IStoreApp.Tab.Item | undefined {
      const index = this.getCurrentIndex

      return index === undefined ? undefined : state.tabs[index]
    },

    // get tab name list that should not appear
    getTabBlackListName() {
      return tabBlackListName
    },
  },

  actions: {
    /**
     * @description set single tab state through index in tabs
     */
    setTabByIndex(index: number, payload: Partial<IStoreApp.Tab.Item>) {
      if (index < 0 || index >= this.tabs.length) return

      const target = this.tabs[index]
      if (!target) return

      const newTab = cloneDeep(target)

      merge(newTab, payload)

      this.tabs.splice(index, 1, newTab)
    },

    /**
     * @description set single tab state through name in tabs
     */
    setTabByName(name: string, payload: Partial<IStoreApp.Tab.Item>) {
      const index = this.tabs.findIndex((i) => i.name === name)
      if (index !== -1) this.setTabByIndex(index, payload)
    },

    /**
     * @description set single tab meta data
     */
    setTabMeta(name: string, meta: IStoreApp.Tab.Meta) {
      const index = this.tabs.findIndex((i) => i.name === name)

      if (index === -1) return

      this.setTabByIndex(index, {
        meta,
      })
    },

    /**
     * @description set current tab meta data
     */
    setCurrentTabMeta(meta: IStoreApp.Tab.Meta) {
      const currentTab = this.getCurrentTab

      if (!currentTab) return

      this.setTabMeta(currentTab.name, meta)
    },

    /**
     * @description set tab dynamic title
     * support speed and title horizontal scrolling
     */
    setTabTitle(name: string, title: string, options?: IStoreApp.Tab.MetaExtendTitleOptions) {
      const index = this.tabs.findIndex((i) => i.name === name)

      if (index === -1) return

      this.setTabByIndex(index, {
        meta: {
          _title: title,
          _title_maxLength: options?.maxLength,
          _title_speed: options?.speed,
        },
      })

      if (options?.timeout) {
        const tab = this.tabs[index]
        if (!tab) return
        const name = tab.name

        const { stop } = useTimeoutFn(() => {
          this.recoverTabTitle(name)
        }, options.timeout)

        _title_map_.set(name, stop)
      }
    },

    /**
     * @description recover tab title
     */
    recoverTabTitle(name: string) {
      const index = this.tabs.findIndex((i) => i.name === name)

      if (index === -1) return

      const tab = this.tabs[index]
      if (!tab) return

      this.setTabByIndex(index, {
        meta: {
          _title: tab.meta.title,
        },
      })

      _title_map_.get(name) && _title_map_.get(name)()
      _title_map_.delete(name)
    },

    /**
     * @description set current tab dynamic title
     * support timeout and title scrolling
     */
    setCurrentTabTitle(title: string, options?: IStoreApp.Tab.MetaExtendTitleOptions) {
      const currentTab = this.getCurrentTab

      if (!currentTab) return

      this.setTabTitle(currentTab.name, title, options)
    },

    /**
     * @description recover current tab title
     */
    recoverCurrentTabTitle() {
      const currentTab = this.getCurrentTab

      if (!currentTab) return

      this.recoverTabTitle(currentTab.name)
    },

    /**
     * @description set tab dynamic icon
     * support timeout and bounce animate
     */
    setTabIcon(name: string, icon: string, options?: IStoreApp.Tab.MetaExtendIconOptions) {
      const index = this.tabs.findIndex((i) => i.name === name)

      if (index === -1) return

      this.setTabByIndex(index, {
        meta: {
          _icon: icon,
          _icon_animate: options?.animate,
          _icon_animate_duration: options?.duration,
        },
      })

      if (options?.timeout) {
        const tab = this.tabs[index]
        if (!tab) return
        const name = tab.name

        const { stop } = useTimeoutFn(() => {
          this.recoverTabIcon(name)
        }, options.timeout)

        _icon_map_.set(name, stop)
      }
    },

    /**
     * @description recover tab icon
     */
    recoverTabIcon(name: string) {
      const index = this.tabs.findIndex((i) => i.name === name)

      if (index === -1) return

      const tab = this.tabs[index]
      if (!tab) return

      this.setTabByIndex(index, {
        meta: {
          _icon: tab.meta.icon,
          _icon_animate: false,
        },
      })

      _icon_map_.get(name) && _icon_map_.get(name)()
      _icon_map_.delete(name)
    },

    /**
     * @description set current tab dynamic icon
     * support timeout and bounce animate
     */
    setCurrentTabIcon(icon: string, options?: IStoreApp.Tab.MetaExtendIconOptions) {
      const currentTab = this.getCurrentTab

      if (!currentTab) return

      this.setTabIcon(currentTab.name, icon, options)
    },

    /**
     * @description recover current tab icon
     */
    recoverCurrentTabIcon() {
      const currentTab = this.getCurrentTab

      if (!currentTab) return

      this.recoverTabIcon(currentTab.name)
    },

    setTabs(payload: IStoreApp.Tab.Item[]) {
      this.tabs = payload
    },

    setVisitedTabs() {
      // set visited tabs
      this.visitedTabs.set(
        AppConstSymbolKey.TABS_KEY,
        this.tabs.map((item) => item.name),
      )
    },

    /**
     * @description create tab object based on route object
     */
    createTabByRoute(route: RouteLocationNormalizedLoaded): IStoreApp.Tab.Item {
      return {
        name: route.name as string,
        path: route.path,
        meta: route.meta,
        query: route.query,
        params: route.params,
      }
    },

    /**
     * @description create tabs main function
     */
    createTabs(payload: IStoreApp.Tab.Item, method: 'push' | 'unshift' = 'push') {
      // redirect/404 etc pages do not need to add into tab
      if (this.getTabBlackListName.includes(payload.name)) return

      const index = this.tabs.findIndex((item) => item.name === payload.name)

      // not found
      if (index === -1) {
        const cached = this.visitedTabs.get(AppConstSymbolKey.TABS_KEY)

        // TODO what if detail page multiple ? cannot just use name as a key, maybe should use fullPath

        // use payload.name to splice the existed one in tabs
        const index1 = this.tabs.findIndex((i) => i.meta.menuActiveName === payload.name)

        const activeTab = index1 === -1 ? undefined : this.tabs[index1]

        if (activeTab?.meta.menuActiveSameTab) {
          this.tabs.splice(index1, 1, payload)
          return
        }

        // use payload.meta.menuActiveName to splice the existed one in tabs
        const index2 = this.tabs.findIndex((i) => i.name === payload.meta.menuActiveName)

        if (index2 !== -1 && payload.meta.menuActiveSameTab) {
          this.tabs.splice(index2, 1, payload)
          return
        }

        if (!cached || (cached && !cached.includes(payload.name))) this.tabs[method](payload)
      }
      // else {
      //   // if found, update tab
      //   this.tabs[index] = payload
      // }

      this.setVisitedTabs()
    },

    /**
     * @description delete multiple tabs based on name list
     */
    deleteTabsByNameList(lists: string[]) {
      this.tabs = this.tabs.filter((i) => !lists.includes(i.name))
    },

    /**
     * @description delete single tab based on name and type
     */
    async deleteTabs(
      name: string,
      type: ValueOfAppConstTabDeleteType = AppConstTabDeleteType.TAB_SINGLE,
    ) {
      const { currentRoute } = AppRouter
      const currentRouteName = currentRoute.value.name as string

      const index = this.tabs.findIndex((item) => item.name === name)

      if (index === -1) return

      const currentTab = this.tabs[index]
      if (!currentTab) return

      switch (type) {
        case AppConstTabDeleteType.TAB_SINGLE:
          // if close current tab, router push forward or backward
          if (currentRouteName === name) {
            if (currentTab.meta.leaveTip) {
              const { confirmed } = await useAppConfirm(AppI18n().global.t('app.base.leaveTip'), {
                closable: false,
                closeOnEsc: false,
                maskClosable: false,
              })

              if (confirmed) {
                // simple splice
                this.tabs.splice(index, 1)
              }
            } else {
              // simple splice
              this.tabs.splice(index, 1)
            }

            const next = this.tabs[index]
            const previous = this.tabs[index - 1]

            // Got next tab, push to next. Else push to previous one
            const fallback = next ?? previous
            if (fallback) await this.goTab(fallback.name, fallback.query, fallback.params)
          } else {
            // simple splice
            this.tabs.splice(index, 1)
          }
          break

        case AppConstTabDeleteType.TAB_LEFT:
          {
            const nameList: string[] = []

            this.tabs.forEach((item, i) => {
              if (i < index && !item.meta.affix) nameList.push(item.name)
            })

            // If left include current page, we need to push to target route
            if (nameList.includes(currentRouteName))
              await this.goTab(name, currentTab.query, currentTab.params)

            this.deleteTabsByNameList(nameList)
          }
          break

        case AppConstTabDeleteType.TAB_RIGHT:
          {
            const nameList: string[] = []

            this.tabs.forEach((item, i) => {
              if (i > index && !item.meta.affix) nameList.push(item.name)
            })

            // If right include current page, we need to push to target route
            if (nameList.includes(currentRouteName))
              await this.goTab(name, currentTab.query, currentTab.params)

            this.deleteTabsByNameList(nameList)
          }
          break

        case AppConstTabDeleteType.TAB_OTHER:
          {
            const nameList: string[] = []

            this.tabs.forEach((item) => {
              // find no affixed tabs except self
              if (item.name !== name && !item.meta.affix) nameList.push(item.name)
            })

            // If the closed one is not current route, we need to push to target route
            if (currentRouteName !== name)
              await this.goTab(name, currentTab.query, currentTab.params)

            this.deleteTabsByNameList(nameList)
          }
          break

        case AppConstTabDeleteType.TAB_ALL:
          {
            const nameList: string[] = []
            const appStoreMenu = useAppStoreMenu()

            this.tabs.forEach((item) => {
              // find all not affixed tabs
              if (!item.meta.affix) nameList.push(item.name)
            })

            // Just back to index page
            await this.goTab(appStoreMenu.getIndexMenuName!, currentTab.query, currentTab.params)

            this.deleteTabsByNameList(nameList)
          }
          break

        default:
          break
      }

      this.setVisitedTabs()
    },

    /**
     * @description change two tabs position by index
     */
    changeTabOrder(oldIndex: number, newIndex: number) {
      const currentTab = this.tabs[oldIndex]
      if (!currentTab) return

      this.tabs.splice(oldIndex, 1)
      this.tabs.splice(newIndex, 0, currentTab)
    },

    /**
     * @description sort tabs based on affixed tabs
     */
    sortTabs() {
      this.tabs = this.tabs.sort((a, b) => Number(b.meta.affix) - Number(a.meta.affix))
    },

    /**
     * @description click tab and push to target route
     */
    async goTab(name: string, query?: any, params?: any) {
      await useAppRouterPush({
        name,
        query,
        params,
      })
    },

    /**
     * @description set initial affixed tabs
     */
    setAffixedTabs(payload: IStoreApp.Tab.Item[]) {
      payload.map((tab) => this.createTabs(tab, 'unshift'))
    },

    /**
     * @description set iframe list
     */
    setIframeList(payload: IStoreApp.Tab.Iframe[]) {
      this.iframeList = payload
    },

    /**
     * @description leave some room for tab index for beauty
     */
    leaveRoomForTabs(index: number) {
      // to keep current tab close to center
      if (index > 5) {
        if (index + 3 > this.tabs.length) {
          return index
        }
        return index - 4
      }

      // first ten tabs just don't scroll anyway
      if (index < 10) return 0

      return index
    },
  },
})

const useAppStoreTabOutside = () => useAppStoreTabInside(store)

export function useAppStoreTab() {
  if (getCurrentInstance()) return useAppStoreTabInside()
  return useAppStoreTabOutside()
}
