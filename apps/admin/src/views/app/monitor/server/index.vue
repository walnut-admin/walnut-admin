<script lang="ts" setup>
import { AppPermissions } from '@walnut/contract'
import AppMonitorServerBattery from './src/battery.vue'
import AppMonitorServerCPU from './src/cpu.vue'
import AppMonitorServerDisk from './src/disk.vue'
import AppMonitorServerMem from './src/mem.vue'
import AppMonitorServerNetwork from './src/network.vue'
import OpsOverview from './src/OpsOverview'
import AppMonitorServerOS from './src/os.vue'
import AppMonitorServerSystem from './src/system.vue'
import AppMonitorServerTime from './src/time.vue'

defineOptions({
  name: 'AppMonitorServer',
})
</script>

<template>
  <!--
    Round12 只读运维总览：折进现有「服务监控」页顶部（零新路由 / 零 seed）。
    权限复用 app:monitor:server:system；无权限时 WAppAuthorize 不渲染插槽（不会发起请求）。
  -->
  <div class="mb-1">
    <WAppAuthorize
      :value="AppPermissions.MONITOR.SERVER.SYSTEM"
      preset="tip"
      preset-width="100%"
      preset-height="260px"
    >
      <WTransition transition-name="fade-down" appear>
        <OpsOverview />
      </WTransition>
    </WAppAuthorize>
  </div>

  <n-grid cols="1 s:1 m:1 l:2 xl:2 2xl:2" :x-gap="4" :y-gap="4" responsive="screen">
    <n-grid-item>
      <n-grid cols="1" :x-gap="4" :y-gap="4" responsive="screen">
        <n-grid-item>
          <WAppAuthorize
            :value="AppPermissions.MONITOR.SERVER.CPU"
            preset="tip"
            preset-width="100%"
            preset-height="230px"
          >
            <WTransition transition-name="fade-down" appear>
              <AppMonitorServerCPU />
            </WTransition>
          </WAppAuthorize>
        </n-grid-item>

        <n-grid-item>
          <WAppAuthorize
            :value="AppPermissions.MONITOR.SERVER.MEMORY"
            preset="tip"
            preset-width="100%"
            preset-height="230px"
          >
            <WTransition transition-name="fade-down" appear :duration="400">
              <AppMonitorServerMem />
            </WTransition>
          </WAppAuthorize>
        </n-grid-item>

        <n-grid-item>
          <WAppAuthorize
            :value="AppPermissions.MONITOR.SERVER.OS"
            preset="tip"
            preset-width="100%"
            preset-height="230px"
          >
            <WTransition transition-name="fade-down" appear :duration="500">
              <AppMonitorServerOS />
            </WTransition>
          </WAppAuthorize>
        </n-grid-item>

        <n-grid-item>
          <WAppAuthorize
            :value="AppPermissions.MONITOR.SERVER.SYSTEM"
            preset="tip"
            preset-width="100%"
            preset-height="230px"
          >
            <WTransition transition-name="fade-down" appear :duration="600">
              <AppMonitorServerSystem />
            </WTransition>
          </WAppAuthorize>
        </n-grid-item>
      </n-grid>
    </n-grid-item>

    <n-grid-item>
      <n-grid cols="1" :x-gap="4" :y-gap="4" responsive="screen">
        <n-grid-item>
          <WAppAuthorize
            :value="AppPermissions.MONITOR.SERVER.DISK"
            preset="tip"
            preset-width="100%"
            preset-height="230px"
          >
            <WTransition transition-name="fade-down" appear :duration="700">
              <AppMonitorServerDisk />
            </WTransition>
          </WAppAuthorize>
        </n-grid-item>

        <n-grid-item>
          <WAppAuthorize
            :value="AppPermissions.MONITOR.SERVER.BATTERY"
            preset="tip"
            preset-width="100%"
            preset-height="230px"
          >
            <WTransition transition-name="fade-down" appear :duration="800">
              <AppMonitorServerBattery />
            </WTransition>
          </WAppAuthorize>
        </n-grid-item>

        <n-grid-item>
          <WAppAuthorize
            :value="AppPermissions.MONITOR.SERVER.TIME"
            preset="tip"
            preset-width="100%"
            preset-height="230px"
          >
            <WTransition transition-name="fade-down" appear :duration="900">
              <AppMonitorServerTime />
            </WTransition>
          </WAppAuthorize>
        </n-grid-item>

        <n-grid-item>
          <WAppAuthorize
            :value="AppPermissions.MONITOR.SERVER.NETWORK"
            preset="tip"
            preset-width="100%"
            preset-height="230px"
          >
            <WTransition transition-name="fade-down" appear :duration="1000">
              <AppMonitorServerNetwork />
            </WTransition>
          </WAppAuthorize>
        </n-grid-item>
      </n-grid>
    </n-grid-item>
  </n-grid>
</template>
