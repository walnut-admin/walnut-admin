<script lang="ts" setup>
import { computed, ref } from 'vue'
import { useAppStoreGeoIP } from '@/store/modules/app/app-geo-ip'
import { useAppStoreKey } from '@/store/modules/app/app-key'

defineOptions({
  name: 'LocationPickerDemo',
  defaultView: false,
})

const state = ref({
  location1: '',
  location2: '126.544844,45.726521',
})

const appStoreKey = useAppStoreKey()
const appStoreGeoIP = useAppStoreGeoIP()

const defaultCenter = computed(() => ({
  lng: appStoreGeoIP.getLng,
  lat: appStoreGeoIP.getLat,
}))

// 原组件在打开地图时读宿主 store（`initBaiduKey` + geo 经纬度）；迁包后这些值由消费点注入。
// AK 走异步 provider：首次打开地图时先等 `initBaiduKey()`，避免点击早于网络返回时用空 AK
// 拼百度脚本 URL（组件在 loadBMapGL 前 await 它）。
const baiduAkProvider = async () => {
  await appStoreKey.initBaiduKey()
  return appStoreKey.getBaiduAK
}
</script>

<template>
  <WDemoCard title="Location Picker based on baidu map">
    <WJSON :value="state" />

    <n-list>
      <n-list-item>
        <WTitle prefix="bar" class="mb-2"> Basic usage </WTitle>

        <WLocationPicker
          v-model:value="state.location1"
          :ak-provider="baiduAkProvider"
          :default-center="defaultCenter"
        />
      </n-list-item>

      <n-list-item>
        <WTitle prefix="bar" class="mb-2"> Feedback </WTitle>

        <WLocationPicker
          v-model:value="state.location2"
          :ak-provider="baiduAkProvider"
          :default-center="defaultCenter"
        />
      </n-list-item>
    </n-list>
  </WDemoCard>
</template>
