<script setup lang="ts">
import { useRouter } from 'vue-router'

/**
 * 扫码确认占位（M2 才实现）。
 *
 * M2 才引入相机 / 相册插件、权限与隐私声明，并接 `/auth/qr/scan|confirm`；
 * 本页**不申请任何原生权限**、不打开相机，只留路由与入口。
 */
const router = useRouter()
</script>

<template>
  <main class="scan" data-testid="scan-screen">
    <h1 class="title">扫码确认</h1>
    <p class="hint">
      扫码登录确认将在 M2 批次开放。本页目前只是占位路由：不申请相机 / 相册权限，也不调用
      <code>/auth/qr/scan</code> 或 <code>/auth/qr/confirm</code>。
    </p>

    <button type="button" class="secondary" @click="router.back()">返回</button>
  </main>
</template>

<style scoped>
.scan {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 440px;
  min-height: 100vh;
  margin: 0 auto;
  padding: 48px 20px calc(24px + env(safe-area-inset-bottom));
}

.title {
  margin: 0;
  font-size: 26px;
  font-weight: 700;
}

.hint {
  margin: 0;
  padding: 16px;
  border: 1px dashed #334155;
  border-radius: 12px;
  font-size: 14px;
  line-height: 1.7;
  color: #94a3b8;
}

.hint code {
  color: #cbd5e1;
}

.secondary {
  padding: 12px;
  border: 0;
  border-radius: 10px;
  background: #334155;
  color: #e2e8f0;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}
</style>
