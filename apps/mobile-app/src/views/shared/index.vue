<script setup lang="ts">
import type {
  SharedAreaFeedbackSummary,
  SharedAreaNode,
  SharedStsSummary,
  SharedVendorKeysSummary,
} from '@/api/shared'
import { computed, onMounted, reactive } from 'vue'
import { useRouter } from 'vue-router'
import { sessionApi, sharedApi } from '@/api'
import { decodeAccessTokenPayload } from '@/session/jwt'

/**
 * 共享能力（区划 / vendor keys / Ali STS）移动端消费页。
 *
 * 四个调用全部走真实后端全局共享端点；权限由服务端显式权限点判定（无权限 → 40105）。
 * vendor keys 的 B 与 STS 三字段是设备 RSA 信封，由 `http.decryptResponseField`（设备私钥）解包；
 * 页面只展示掩码 / 长度，不显示明文凭据。`刷新` 重新拉取全部区块（用于权限变更后的快照刷新）。
 */

interface SectionState<T> {
  loading: boolean
  error: string
  data: T | null
}

const router = useRouter()

const area = reactive<SectionState<SharedAreaNode[]>>({ loading: false, error: '', data: null })
const feedback = reactive<SectionState<SharedAreaFeedbackSummary>>({
  loading: false,
  error: '',
  data: null,
})
const vendor = reactive<SectionState<SharedVendorKeysSummary>>({
  loading: false,
  error: '',
  data: null,
})
const sts = reactive<SectionState<SharedStsSummary>>({ loading: false, error: '', data: null })

const userId = computed(() => {
  const session = sessionApi.getSession()
  if (session === null) return ''
  return decodeAccessTokenPayload(session.accessToken)?.userId ?? ''
})
const stsPrefix = computed(() => (userId.value === '' ? 'u/<userId>/' : `u/${userId.value}/`))
const busy = computed(() => area.loading || feedback.loading || vendor.loading || sts.loading)
const summary = computed(() => {
  if (busy.value) return '正在加载共享能力…'
  const sections = [area, feedback, vendor, sts]
  const errors = sections.filter((section) => section.error !== '').length
  if (errors === 0) return '共享能力已加载（4/4）'
  if (errors === sections.length) return '全部共享能力被拒绝（4 项）'
  return `${errors} 项被拒绝 / ${sections.length - errors} 项可用`
})

function describeError(reason: unknown): string {
  if (reason !== null && typeof reason === 'object') {
    const code = (reason as { code?: unknown }).code
    const message = reason instanceof Error ? reason.message : String(reason)
    return typeof code === 'number' ? `${message}（${code}）` : message
  }
  return String(reason)
}

async function loadArea(): Promise<void> {
  area.loading = true
  area.error = ''
  try {
    area.data = await sharedApi.listProvinces()
  } catch (reason) {
    area.data = null
    area.error = describeError(reason)
  } finally {
    area.loading = false
  }
}

async function loadFeedback(): Promise<void> {
  feedback.loading = true
  feedback.error = ''
  try {
    const codes = area.data !== null && area.data.length > 0 ? [area.data[0]!.code] : ['110000']
    feedback.data = await sharedApi.getAreaFeedback(codes)
  } catch (reason) {
    feedback.data = null
    feedback.error = describeError(reason)
  } finally {
    feedback.loading = false
  }
}

async function loadVendor(): Promise<void> {
  vendor.loading = true
  vendor.error = ''
  try {
    vendor.data = await sharedApi.getVendorKeys()
  } catch (reason) {
    vendor.data = null
    vendor.error = describeError(reason)
  } finally {
    vendor.loading = false
  }
}

async function loadSts(): Promise<void> {
  sts.loading = true
  sts.error = ''
  try {
    sts.data = await sharedApi.getStsToken()
  } catch (reason) {
    sts.data = null
    sts.error = describeError(reason)
  } finally {
    sts.loading = false
  }
}

async function refreshAll(): Promise<void> {
  if (busy.value) return
  await loadArea()
  await loadFeedback()
  await loadVendor()
  await loadSts()
}

onMounted(refreshAll)
</script>

<template>
  <main class="shared" data-testid="shared-screen">
    <header class="head">
      <button
        type="button"
        class="back"
        aria-label="返回首页"
        data-testid="shared-back"
        @click="router.push({ name: 'home' })"
      >
        ‹ 首页
      </button>
      <h1>共享能力</h1>
      <p class="subtitle">区划 · vendor keys · Ali STS</p>
    </header>

    <div class="toolbar">
      <p class="summary" data-testid="shared-summary">{{ summary }}</p>
      <button
        type="button"
        class="primary refresh"
        data-testid="shared-refresh"
        :disabled="busy"
        @click="refreshAll"
      >
        {{ busy ? '加载中…' : '刷新' }}
      </button>
    </div>

    <section class="card" data-testid="shared-area-card">
      <h2>行政区划（children）</h2>
      <p v-if="area.error" class="error" role="alert" data-testid="shared-area-error">
        {{ area.error }}
      </p>
      <p v-else-if="area.loading" class="muted">加载中…</p>
      <template v-else-if="area.data">
        <div data-testid="shared-area-data">
          <dl class="facts">
            <div>
              <dt>省级数量</dt>
              <dd data-testid="shared-area-count">{{ area.data.length }}</dd>
            </div>
            <div>
              <dt>省级示例</dt>
              <dd data-testid="shared-area-names">
                {{
                  area.data
                    .slice(0, 3)
                    .map((node) => node.name)
                    .join(' · ')
                }}
              </dd>
            </div>
          </dl>
        </div>
      </template>
    </section>

    <section class="card" data-testid="shared-feedback-card">
      <h2>区划反馈（feedback）</h2>
      <p v-if="feedback.error" class="error" role="alert" data-testid="shared-feedback-error">
        {{ feedback.error }}
      </p>
      <p v-else-if="feedback.loading" class="muted">加载中…</p>
      <template v-else-if="feedback.data">
        <div data-testid="shared-feedback-data">
          <dl class="facts">
            <div>
              <dt>反馈节点数</dt>
              <dd data-testid="shared-feedback-count">{{ feedback.data.count }}</dd>
            </div>
            <div>
              <dt>根节点</dt>
              <dd data-testid="shared-feedback-roots">
                {{ feedback.data.rootNames.join(' · ') || '（空）' }}
              </dd>
            </div>
          </dl>
        </div>
      </template>
    </section>

    <section class="card" data-testid="shared-vendor-card">
      <h2>vendor keys（RSA 信封解密）</h2>
      <p v-if="vendor.error" class="error" role="alert" data-testid="shared-vendor-error">
        {{ vendor.error }}
      </p>
      <p v-else-if="vendor.loading" class="muted">加载中…</p>
      <template v-else-if="vendor.data">
        <div data-testid="shared-vendor-data">
          <dl class="facts">
            <div>
              <dt>百度 AK（已解密）</dt>
              <dd data-testid="shared-vendor-masked">{{ vendor.data.baiduKeyMasked }}</dd>
            </div>
            <div>
              <dt>明文字符数</dt>
              <dd data-testid="shared-vendor-length">{{ vendor.data.baiduKeyLength }}</dd>
            </div>
          </dl>
        </div>
      </template>
    </section>

    <section class="card" data-testid="shared-sts-card">
      <h2>Ali STS（3 字段 RSA 信封解密）</h2>
      <p v-if="sts.error" class="error" role="alert" data-testid="shared-sts-error">
        {{ sts.error }}
      </p>
      <p v-else-if="sts.loading" class="muted">加载中…</p>
      <template v-else-if="sts.data">
        <div data-testid="shared-sts-data">
          <dl class="facts">
            <div>
              <dt>Region / Bucket</dt>
              <dd data-testid="shared-sts-region">{{ sts.data.region }} / {{ sts.data.bucket }}</dd>
            </div>
            <div>
              <dt>AccessKeyId（已解密）</dt>
              <dd data-testid="shared-sts-id">
                {{ sts.data.accessKeyIdMasked }}（{{ sts.data.accessKeyIdLength }} 位）
              </dd>
            </div>
            <div>
              <dt>Secret / Token</dt>
              <dd data-testid="shared-sts-secret">
                已解密（{{ sts.data.accessKeySecretLength }} / {{ sts.data.stsTokenLength }} 位）
              </dd>
            </div>
            <div>
              <dt>本人前缀（AT userId）</dt>
              <dd data-testid="shared-sts-prefix">{{ stsPrefix }}</dd>
            </div>
          </dl>
        </div>
      </template>
    </section>
  </main>
</template>

<style scoped>
.shared {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 440px;
  min-height: 100vh;
  margin: 0 auto;
  padding: 28px 18px calc(20px + env(safe-area-inset-bottom));
}

.head {
  text-align: center;
}

.head h1 {
  margin: 6px 0 4px;
  font-size: 28px;
  font-weight: 700;
}

.subtitle {
  margin: 0;
  font-size: 12px;
  color: #94a3b8;
}

.back {
  align-self: flex-start;
  padding: 6px 10px;
  border: 1px solid #475569;
  border-radius: 10px;
  background: transparent;
  color: #cbd5e1;
  font-size: 13px;
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.summary {
  margin: 0;
  font-size: 13px;
  color: #cbd5e1;
}

.refresh {
  flex-shrink: 0;
  padding: 8px 18px;
  border: none;
  border-radius: 999px;
  background: #2563eb;
  color: #ffffff;
  font-size: 14px;
}

.refresh:disabled {
  opacity: 0.55;
}

.card {
  padding: 16px;
  border: 1px solid #334155;
  border-radius: 16px;
  background: #1e293b;
}

.card h2 {
  margin: 0 0 10px;
  font-size: 15px;
  font-weight: 600;
  color: #e2e8f0;
}

.facts {
  display: grid;
  gap: 8px;
  margin: 0;
}

.facts > div {
  display: grid;
  grid-template-columns: 118px 1fr;
  gap: 8px;
  align-items: baseline;
}

.facts dt {
  margin: 0;
  font-size: 12px;
  color: #94a3b8;
}

.facts dd {
  margin: 0;
  font-size: 13px;
  color: #f1f5f9;
  word-break: break-all;
}

.error {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: #fca5a5;
  word-break: break-word;
}

.muted {
  margin: 0;
  font-size: 13px;
  color: #94a3b8;
}
</style>
