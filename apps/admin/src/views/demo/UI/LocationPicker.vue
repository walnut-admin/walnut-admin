<script lang="ts" setup>
import { computed, onMounted, ref } from 'vue'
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

// 原组件在打开地图时读宿主 store（`initBaiduKey` + geo 经纬度）；迁包后这些值由消费点注入
const defaultCenter = computed(() => ({
  lng: appStoreGeoIP.getLng,
  lat: appStoreGeoIP.getLat,
}))

onMounted(() => {
  void appStoreKey.initBaiduKey()
})
</script>

<template>
  <WDemoCard title="Location Picker based on baidu map">
    <WJSON :value="state" />

    <n-list>
      <n-list-item>
        <WTitle prefix="bar" class="mb-2"> Basic usage </WTitle>

        <WLocationPicker
          v-model:value="state.location1"
          :ak="appStoreKey.getBaiduAK"
          :default-center="defaultCenter"
        />
      </n-list-item>

      <n-list-item>
        <WTitle prefix="bar" class="mb-2"> Feedback </WTitle>

        <WLocationPicker
          v-model:value="state.location2"
          :ak="appStoreKey.getBaiduAK"
          :default-center="defaultCenter"
        />
      </n-list-item>
    </n-list>
  </WDemoCard>
</template>
