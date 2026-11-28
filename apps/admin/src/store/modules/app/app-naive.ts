import type { NotificationPlacement, NotificationReactive } from 'naive-ui'
import type { CSSProperties } from 'vue'
import type { IStoreApp } from '@/store/types'
import { defineStore } from 'pinia'
import { getCurrentInstance } from 'vue'
import { StoreKeys } from '../../constant'
import { store } from '../../pinia'

const useAppStoreNaiveInside = defineStore(StoreKeys.APP_MSG, {
  state: (): IStoreApp.Naive => ({
    notiMax: 5,
    msgMax: 5,
    notiPlacement: 'top-right',
    msgPlacement: 'top',
    notiContainerStyle: {},
    currentNotiInst: null,
    currentMsgInst: null,
  }),

  getters: {
    getNotiMax: (state) => state.notiMax,
    getMsgMax: (state) => state.msgMax,

    getNotiPlacement: (state) => state.notiPlacement,
    getMsgPlacement: (state) => state.msgPlacement,

    getNotiContainerStyle: (state) => state.notiContainerStyle,
    getCurrentNotiInst: (state) => state.currentNotiInst,
    getCurrentMsgInst: (state) => state.currentMsgInst,
  },

  actions: {
    /**
     * notificaiton
     */
    setNotiPlacement(payload: NotificationPlacement) {
      this.notiPlacement = payload
    },

    setNotiContainerStyle(payload: CSSProperties) {
      this.notiContainerStyle = payload
    },

    setCurrentNotiInst(payload: NotificationReactive | null) {
      this.currentNotiInst = payload
    },

    destroyCurrentNotiInst() {
      return new Promise((resolve) => {
        this.currentNotiInst?.destroy()
        this.setCurrentNotiInst(null)
        resolve(true)
      })
    },

    destroyAllNotiInst() {
      // 直接取全局实例（`useAppNotification()` 就是 `() => window.$notification`）。
      // 不 import `@/hooks/component/useNoti`：那个 hook 反过来要用本 store，模块级互引成环。
      window.$notification.destroyAll()
    },

    /**
     * message
     */
    setMsgPlacement(payload: NotificationPlacement) {
      this.msgPlacement = payload
    },
  },
})

const useAppStoreNaiveOutside = () => useAppStoreNaiveInside(store)

export function useAppStoreNaive() {
  if (getCurrentInstance()) return useAppStoreNaiveInside()
  return useAppStoreNaiveOutside()
}
