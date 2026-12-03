<script setup lang="ts">
import { Capacitor } from '@capacitor/core'
import { Locale } from '@walnut/contract'
import { stripApiPrefix } from '@walnut/utils'
import { computed, onMounted, ref } from 'vue'
import { fetchLocaleMessage } from '@/api/locale'

const platform = Capacitor.getPlatform()
const locale = Locale.zh_CN

// 共享层纯函数在首页露一次真实输出（不是写死的说明文案）。
const backendPath = stripApiPrefix('/w/v1/system/locale/message/zh_CN', 'w', '1')

const messages = ref<Record<string, string | null>>({})
const loading = ref(true)
const error = ref('')

const messageCount = computed(() => Object.keys(messages.value).length)

onMounted(async () => {
  try {
    messages.value = await fetchLocaleMessage(locale)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <main class="home" data-testid="home-screen">
    <h1 class="title">Walnut Mobile</h1>
    <p class="subtitle">Vue 3 + Vite + Capacitor 骨架</p>

    <dl class="facts">
      <div>
        <dt>平台</dt>
        <dd data-testid="platform">{{ platform }}</dd>
      </div>
      <div>
        <dt>共享 contract</dt>
        <dd>Locale.{{ locale }} = {{ locale }}</dd>
      </div>
      <div>
        <dt>共享 utils</dt>
        <dd>{{ backendPath }}</dd>
      </div>
      <div>
        <dt>后端语言包</dt>
        <dd data-testid="locale-count">
          <span v-if="loading">加载中…</span>
          <span v-else-if="error" class="error">失败：{{ error }}</span>
          <span v-else>{{ messageCount }} 条</span>
        </dd>
      </div>
    </dl>
  </main>
</template>

<style scoped>
.home {
  min-height: 100vh;
  padding: 48px 24px;
}

.title {
  margin: 0;
  font-size: 32px;
  font-weight: 700;
}

.subtitle {
  margin: 8px 0 32px;
  color: #94a3b8;
}

.facts {
  display: grid;
  gap: 16px;
  margin: 0;
}

.facts div {
  padding: 16px;
  border: 1px solid #334155;
  border-radius: 12px;
  background: #1e293b;
}

dt {
  margin-bottom: 6px;
  font-size: 13px;
  color: #94a3b8;
}

dd {
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  word-break: break-all;
}

.error {
  color: #fca5a5;
}
</style>
