<script setup lang="ts">
import { computed } from 'vue'
import { RouterView } from 'vue-router'
import { appLock } from '@/app-lock'
import { isGateVisible } from '@/app-lock/state'
import AppLockScreen from '@/views/lock/index.vue'

/**
 * 顶层门禁：指纹锁 locked / blocked 时用锁屏盖住 RouterView。
 * 这样 `/home` 在解锁前根本不会 mount，`sessionApi.restore()` / refresh / 业务请求都不会先发。
 * 未启用指纹锁（默认）或非原生环境时 gate=disabled，行为与原来完全一致。
 */
const lockVisible = computed(() => isGateVisible(appLock.state))
</script>

<template>
  <AppLockScreen v-if="lockVisible" />
  <RouterView v-else />
</template>
