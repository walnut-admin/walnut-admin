import type { AuthCapabilities } from '@/api/auth/capabilities'
import { defineStore } from 'pinia'
import { getCurrentInstance } from 'vue'
import { getAuthCapabilitiesAPI } from '@/api/auth/capabilities'
import { StoreKeys } from '../../constant'
import { store } from '../../pinia'

/** 统一认证能力状态：`null` = 尚未加载 / 加载失败（登录页按 public settings 兜底） */
export interface IStoreAppAuthCapabilities {
  capabilities: AuthCapabilities | null
  loading: boolean
  loaded: boolean
  error: boolean
}

const useAppStoreAuthCapabilitiesInside = defineStore(StoreKeys.APP_AUTH_CAPABILITIES, {
  state: (): IStoreAppAuthCapabilities => ({
    capabilities: null,
    loading: false,
    loaded: false,
    error: false,
  }),

  getters: {
    getCapabilities(state): AuthCapabilities | null {
      return state.capabilities
    },
    getLoading(state): boolean {
      return state.loading
    },
    getLoaded(state): boolean {
      return state.loaded
    },
    getLoadError(state): boolean {
      return state.error
    },
  },

  actions: {
    /** 拉一次统一能力（幂等：并发调用共享首轮结果；失败不抛，由登录页兜底 public settings） */
    async onInitAuthCapabilities() {
      if (this.loading) return

      this.loading = true
      this.error = false

      try {
        this.capabilities = await getAuthCapabilitiesAPI()
        this.loaded = true
      } catch {
        this.error = true
      } finally {
        this.loading = false
      }
    },
  },
})

const useAppStoreAuthCapabilitiesOutside = () => useAppStoreAuthCapabilitiesInside(store)

export function useAppStoreAuthCapabilities() {
  if (getCurrentInstance()) return useAppStoreAuthCapabilitiesInside()
  return useAppStoreAuthCapabilitiesOutside()
}
