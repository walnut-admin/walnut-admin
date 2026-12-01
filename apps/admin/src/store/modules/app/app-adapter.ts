import type { ValueOfAppConstBreakpoint } from '@/const/app'
import type { IStoreApp } from '@/store/types'
import { defineStore } from 'pinia'
import { getCurrentInstance } from 'vue'
import { AppConstBreakpoint } from '@/const/app'
import { StoreKeys } from '../../constant'
import { store } from '../../pinia'

const useAppStoreAdapterInside = defineStore(StoreKeys.APP_ADAPTER, {
  state: (): IStoreApp.Adapter => ({
    device: AppConstBreakpoint.DESKTOP,
  }),

  getters: {
    getDevice(state) {
      return state.device
    },
    isMobile(state) {
      return state.device === AppConstBreakpoint.MOBILE
    },
  },

  actions: {
    setDevice(payload: ValueOfAppConstBreakpoint) {
      this.device = payload
    },
  },
})

const useAppStoreAdapterOutside = () => useAppStoreAdapterInside(store)

export function useAppStoreAdapter() {
  if (getCurrentInstance()) return useAppStoreAdapterInside()
  return useAppStoreAdapterOutside()
}
