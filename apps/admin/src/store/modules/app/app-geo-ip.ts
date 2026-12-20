import type { Nullable } from 'easy-fns-ts'
import type { IStoreApp } from '@/store/types'
import { useAppStorageSync } from '@walnut/client/persistent/storage/sync'
import { defineStore } from 'pinia'
import { getCurrentInstance } from 'vue'
import { AppConstPersistKey } from '@/const/persistent'
import { StoreKeys } from '../../constant'
import { store } from '../../pinia'

/**
 * Device ID 的持久化标记（`GEO_IP_DEVICE_ID` / `GEO_IP_GEO_INFO`）。
 * Device ID 生命周期（ensure / reset / 单飞 / 形态判据 → 注册 → 写盘）由
 * `@walnut/device-identity-sdk` 拥有（`device-identity.ts` 的 `DeviceIdPort` 适配本 store 与
 * `POST /system/device/initial`）；本 store 只做 Pinia 状态投影 + 旧动作面（setup / reset）。
 */
const deviceId = useAppStorageSync<Nullable<string>>(AppConstPersistKey.GEO_IP_DEVICE_ID, null)

const geoInfo = useAppStorageSync<IStoreApp.GeoIP['geoInfo']>(AppConstPersistKey.GEO_IP_GEO_INFO, {
  countryCode: '',
  longitude: 0,
  latitude: 0,
})

const useAppStoreGeoIPInside = defineStore(StoreKeys.APP_GEO_IP, {
  state: (): IStoreApp.GeoIP => ({
    deviceId,
    geoInfo: geoInfo.value,
  }),

  getters: {
    getDeviceId(state) {
      return state.deviceId
    },
    getLng(state) {
      return state.geoInfo.longitude as number
    },
    getLat(state) {
      return state.geoInfo.latitude as number
    },
    getCountryCode(state) {
      return state.geoInfo.countryCode
    },
  },

  actions: {
    async setupDeviceId() {
      if (this.getDeviceId) {
        return
      }
      const { getAdminDeviceIdentity } = await import('@/store/modules/app/device-identity')
      // SDK：本地合法值直接复用；缺失 / 旧形态 → `POST /system/device/initial` → 校验 → 写入
      // （adapter 的 DeviceIdPort 同步回填 deviceId + geoInfo）；并发单飞在 SDK 内。
      const id = await getAdminDeviceIdentity().ensureDeviceId()
      if (this.getDeviceId !== id) this.$patch({ deviceId: id })
    },

    /**
     * 自愈：**清掉本机 device 缓存** → 重走 `POST /system/device/initial` → 回填。
     * 40605 的成因之一是「cookie 没了但 localStorage 还留着 deviceId」→ 由 SDK `resetDeviceId`
     * 统一「清本地标记 → 注册 → 读写盘」（与 `/sign/*` 的 40605 自愈同一入口）。
     */
    async resetDeviceId() {
      const { getAdminDeviceIdentity } = await import('@/store/modules/app/device-identity')
      const identity = getAdminDeviceIdentity()
      await identity.resetDeviceId()
      const nextId = identity.peekDeviceId() ?? ''
      if (this.getDeviceId !== nextId) this.$patch({ deviceId: nextId })

      // pre-auth B2：deviceId 重建后旧设备的 pk1 槽不再使用 → 清掉，仅保留新 deviceId 的记录
      // （新设备尚无记录，首次登记 / 40125 heal 会生成）。动态 import 避免 store ↔ preauth 的静态环。
      try {
        const { cleanupPreAuthKeysForDeviceChange } =
          await import('@/utils/http/business/preauth-key')
        await cleanupPreAuthKeysForDeviceChange(nextId === '' ? null : nextId)
      } catch {
        // best-effort：旧槽按旧 deviceId 命名，不再被读取；清理失败不影响新设备初始化。
      }

      return {
        deviceId: nextId,
        countryCode: this.getCountryCode,
        longitude: this.getLng,
        latitude: this.getLat,
      }
    },
  },
})

const useAppStoreGeoIPOutside = () => useAppStoreGeoIPInside(store)

export function useAppStoreGeoIP() {
  if (getCurrentInstance()) return useAppStoreGeoIPInside()
  return useAppStoreGeoIPOutside()
}
