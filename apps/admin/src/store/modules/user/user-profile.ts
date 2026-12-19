import type { SystemUser } from '@walnut/api-types'
import type { IStoreUser } from '@/store/types'
import { RoleMode } from '@walnut/contract/role'
import { upperFirst } from 'easy-fns-ts'
import { defineStore } from 'pinia'
import { getCurrentInstance } from 'vue'
import { getUserProfileAPI } from '@/api/system/user_me'
import { setupSocket } from '@/socket/index'
import { useAppStoreLock } from '@/store/modules/app/app-lock'
import { useAppStoreSettingScope } from '@/store/modules/setting/setting-scope'
import {
  getCurrentSessionRealm,
  shouldInitAdminSessionCapabilities,
} from '@/utils/auth/session-realm'
import { StoreKeys } from '../../constant'
import { store } from '../../pinia'

const useAppStoreUserProfileInside = defineStore(StoreKeys.USER_PROFILE, {
  state: (): IStoreUser.Profile => ({
    profile: {},
  }),

  getters: {
    getUserId(state) {
      return state.profile.id
    },

    getUserName(state) {
      return state.profile.userName
    },

    getDisplayName(): string {
      if (this.profile.nickName) return upperFirst(this.profile.nickName)
      if (this.profile.userName) return upperFirst(this.profile.userName)
      return ''
    },

    getNameFirstLetter(): string {
      return this.getDisplayName.charAt(0)
    },

    getAvatar(): string {
      return this.profile.avatar!
    },

    getRoleList(state) {
      return state.profile.roles_list
    },

    getCurrentRole(state) {
      return state.profile.currentRole
    },

    getCurrentRoleModeIsSwitchable(state) {
      return state.profile.roleMode === RoleMode.SWITCH
    },
  },

  actions: {
    setProfile(payload: Partial<SystemUser>) {
      this.profile = payload
    },

    async getProfile() {
      const data = await getUserProfileAPI()
      this.setProfile(data)

      const appStoreLock = useAppStoreLock()

      // app realm 会话只走自助面：锁屏 / 私有前端设置 / admin socket 仍是 admin-only 端点，
      // 调用会被 40122 拒绝（能力拒绝：只拒本次请求、保留会话）。缺 realm claim 的历史 token 按 admin 处理。
      if (!shouldInitAdminSessionCapabilities(getCurrentSessionRealm())) {
        appStoreLock.$patch({ enable: false, locked: false, lockRoute: {} })
        return
      }

      // set locked preference
      await appStoreLock.onInitLockState()

      // get private settings
      const appSettingScope = useAppStoreSettingScope()
      await appSettingScope.onInitPrivateSettings()

      // setup socket
      setupSocket()
    },

    setAvatar(newAvatar: string) {
      this.setProfile(Object.assign(this.profile, { avatar: newAvatar }))
    },
  },
})

const useAppStoreUserProfileOutside = () => useAppStoreUserProfileInside(store)

export function useAppStoreUserProfile() {
  if (getCurrentInstance()) return useAppStoreUserProfileInside()
  return useAppStoreUserProfileOutside()
}
