import type { ValueOfAppConstTransitionName } from '@walnut/ui-motion/const/transition'
import type { WatermarkProps } from 'naive-ui'
import type { RouteLocationNormalized, RouteRecordRaw } from 'vue-router'
import type { IStoreSetting } from '@/store/types'
import { transitionNames } from '@walnut/ui-motion/const/transition'
import { defineStore } from 'pinia'
import { getCurrentInstance } from 'vue'
import { getPrivateSettingsAPI } from '@/api/app/setting'
import { AppConstBasicMode } from '@/const/app'
import { AppRouter } from '@/router/index'
import { patchRouter } from '@/router/utils/patch'
import { useAppStoreRoute } from '@/store/modules/app/app-route'
import { StoreKeys } from '../../constant'
import { store } from '../../pinia'

const useAppStoreSettingScopeInside = defineStore(StoreKeys.SETTING_SCOPE, {
  state: (): IStoreSetting.Scope => ({
    initialized: false,
    maskUrl: {
      status: true,
      mode: AppConstBasicMode.GLOBAL,
      value: true,
    },
    hijackRefresh: {
      status: true,
      mode: AppConstBasicMode.GLOBAL,
      value: true,
    },
    watermark: {
      status: true,
      mode: AppConstBasicMode.GLOBAL,
      value: {
        content: 'Walnut Admin',
        cross: true,
        fullscreen: true,
        fontSize: 16,
        lineHeight: 16,
        width: 196,
        height: 196,
        rotate: -15,
        xOffset: 12,
        yOffset: 60,
        zIndex: 99999,
      },
    },
    transition: {
      status: true,
      mode: AppConstBasicMode.GLOBAL,
      value: transitionNames.FADE,
    },
  }),

  getters: {
    getMaskUrlStatus: (state) => state.maskUrl.status,
    getMaskUrlValue: (state) => {
      return (route: RouteRecordRaw | RouteLocationNormalized): boolean | undefined => {
        if (state.maskUrl.mode === AppConstBasicMode.GLOBAL) return state.maskUrl.value

        if (state.maskUrl.mode === AppConstBasicMode.SCOPE) {
          return route?.meta?.maskUrl ?? false
        }
      }
    },

    getHijackRefreshStatus: (state) => state.hijackRefresh.status,
    getHijackRefresh: (state) => {
      return (route: RouteLocationNormalized): boolean | undefined => {
        if (state.hijackRefresh.mode === AppConstBasicMode.GLOBAL) return state.hijackRefresh.value

        if (state.hijackRefresh.mode === AppConstBasicMode.SCOPE) {
          return route?.meta?.hijackRefresh ?? false
        }
      }
    },

    getWatermarkStatus: (state) => state.watermark.status,
    getWatermarkConfig: (state) => {
      return (route: RouteLocationNormalized): WatermarkProps | undefined => {
        if (state.watermark.mode === AppConstBasicMode.GLOBAL) return state.watermark.value

        if (state.watermark.mode === AppConstBasicMode.SCOPE) {
          return route?.meta?.watermark ?? {}
        }
      }
    },

    getTransitionStatus: (state) => state.transition.status,
    getTransitionName: (state) => {
      return (route: RouteLocationNormalized): ValueOfAppConstTransitionName | undefined => {
        if (state.transition.mode === AppConstBasicMode.GLOBAL) return state.transition.value

        if (state.transition.mode === AppConstBasicMode.SCOPE) {
          // 生成 meta 把 transition 放宽为 string；前端路由写入面恒为 transitionNames 联合
          return (
            (route?.meta?.transition as ValueOfAppConstTransitionName | undefined) ??
            state.transition.value
          )
        }
      }
    },
  },

  actions: {
    getRouterEnhanceWhiteListCondition(route: RouteLocationNormalized) {
      const appStoreRoute = useAppStoreRoute()
      if (appStoreRoute.isPathInWhiteList(route.path)) return true
      return !this.getMaskUrlStatus || !this.getMaskUrlValue(route)
    },

    async onInitPrivateSettings() {
      if (this.initialized) return

      this.initialized = true
      const res = await getPrivateSettingsAPI()
      this.$patch(res)
      // 把 store 自己（`this`）交给 patchRouter：它不再 import 本模块（那会形成模块级互引）
      patchRouter(AppRouter, this)
    },
  },
})

const useAppStoreSettingScopeOutside = () => useAppStoreSettingScopeInside(store)

export function useAppStoreSettingScope() {
  if (getCurrentInstance()) return useAppStoreSettingScopeInside()
  return useAppStoreSettingScopeOutside()
}
