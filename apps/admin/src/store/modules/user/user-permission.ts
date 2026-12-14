import type { IStoreUser } from '@/store/types'
import { matchesWalnutAdminPermission } from '@walnut/contract'
import { defineStore } from 'pinia'
import { getCurrentInstance } from 'vue'
import { StoreKeys } from '../../constant'
import { store } from '../../pinia'

const useAppStoreUserPermissionInside = defineStore(StoreKeys.USER_PERMISSION, {
  state: (): IStoreUser.Permission => ({
    permissions: [],
  }),

  getters: {},

  actions: {
    setPermissions(payload: string[]) {
      this.permissions = payload
    },

    deletePermission(payload?: string) {
      if (!payload) return true

      const index = this.permissions.findIndex((i) => i === payload)
      this.permissions.splice(index, 1)
    },

    togglePermission(payload?: string) {
      if (!payload) return true

      if (this.hasPermission(payload)) this.deletePermission(payload)
      else this.permissions.push(payload)
    },

    /**
     * 与服务端同一份 matcher（@walnut/contract/permission-match）：精确 + 授予侧通配 +
     * AND/OR；`*` 只在 root 时生效。空 payload → false；不从 `permissions.includes('*')`
     * 推断 root（root 判定只来自服务端权威快照）。精确增删不影响安全判定。
     */
    hasPermission(payload: string) {
      if (!payload) return false

      return matchesWalnutAdminPermission(this.permissions, payload)
    },
  },
})

function useAppStoreUserPermissionOutside() {
  return useAppStoreUserPermissionInside(store)
}

export function useAppStoreUserPermission() {
  if (getCurrentInstance()) return useAppStoreUserPermissionInside()
  return useAppStoreUserPermissionOutside()
}
