<script setup lang="ts">
import type { MobileAuthCapabilities } from '@/api/capabilities'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { authCapabilitiesApi, qrApi, sessionStore } from '@/api'
import { isMobileQrConfirmEnabled } from '@/api/capabilities'
import { createCameraQrScanner } from '@/qr/camera-scanner'
import { decodeQrImageUrl } from '@/qr/decode'
import {
  createQrScanController,
  focusQrDenyButton,
  QR_SCAN_DENY_BUTTON_ID,
} from './scan-controller'

/**
 * 扫码确认页（M2；计划 §3.1 / §3.4 / §7.5 M2）。
 *
 * 路由对所有单载体安装包注册，任何已登录会话按服务端声明的载体确认能力决定是否可用；
 * 最终确认资格由服务端按票与账号校验。能力关闭时服务端回 40122，UI 展示未开放，不清会话。
 * 确认页只展示服务端白名单字段；确认端不持有 Web AT / RT；默认焦点「拒绝」。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

const router = useRouter()
const qrCapabilities = ref<MobileAuthCapabilities | null | undefined>(undefined)
const capabilityLoaded = ref(false)
const supported = computed(
  () => sessionStore.hasSession() && isMobileQrConfirmEnabled(qrCapabilities.value),
)

const controller = createQrScanController({
  api: qrApi,
  scanner: createCameraQrScanner(),
  decode: (imageUrl) => decodeQrImageUrl(imageUrl),
  onApproved: () => {
    void router.replace({ name: 'home', query: { qr: 'approved' } })
  },
  isSessionAlive: () => sessionStore.hasSession(),
})

onMounted(async () => {
  qrCapabilities.value = await authCapabilitiesApi.load()
  capabilityLoaded.value = true
})

const {
  phase,
  scan,
  error,
  permissionDeniedSource,
  sessionEnded,
  busy,
  secondsLeft,
  start,
  approve,
  deny,
  reset,
  dispose,
} = controller

const expired = computed(() => phase.value === 'confirm' && secondsLeft.value <= 0)
const busyLabel = ref('')

watch(phase, async (value) => {
  if (value !== 'confirm') return

  // 默认焦点 = 拒绝；等确认区渲染出按钮后再聚焦。
  await nextTick()
  focusQrDenyButton()
})

function formatTime(value: number | undefined): string {
  return value !== undefined && value > 0 ? new Date(value).toLocaleString('zh-CN') : '未知'
}

function goHome(): void {
  void router.replace({ name: 'home' })
}

function goLogin(): void {
  void router.replace({ name: 'login' })
}

function startCamera(): void {
  busyLabel.value = '正在打开相机…'
  void start('camera').finally(() => {
    busyLabel.value = ''
  })
}

function pickFromPhotos(): void {
  busyLabel.value = '正在打开相册…'
  void start('photos').finally(() => {
    busyLabel.value = ''
  })
}

onUnmounted(dispose)
</script>

<template>
  <main class="scan" data-testid="scan-screen">
    <header class="hero">
      <p class="eyebrow">Walnut · 扫码确认</p>
      <h1 class="title">扫码确认登录</h1>
      <p class="subtitle">扫描网页登录页上的二维码，确认后网页即可登录。</p>
    </header>

    <template v-if="!capabilityLoaded">
      <p class="hint">正在检查扫码确认能力…</p>
    </template>

    <template v-else-if="!supported">
      <p class="hint" role="alert">当前登录会话无法确认扫码登录，请重新登录后再试。</p>
      <button type="button" class="secondary" @click="goHome">返回首页</button>
    </template>

    <template v-else-if="phase === 'idle' || phase === 'capturing' || phase === 'scanning'">
      <p class="hint">
        打开相机扫描网页上的二维码；相机不可用时可从相册选择二维码截图。
        只确认你自己刚在浏览器上发起的登录。
      </p>

      <p v-if="error" class="error" role="alert" data-testid="scan-error">{{ error }}</p>
      <p v-if="permissionDeniedSource === 'camera'" class="info">
        相机权限被拒绝不影响相册通道：可截图网页二维码后从相册选择。
      </p>

      <div class="actions">
        <button
          type="button"
          class="primary"
          :disabled="busy"
          data-testid="scan-start-camera"
          @click="startCamera"
        >
          {{ busy ? busyLabel || '处理中…' : '打开相机扫码' }}
        </button>
        <button
          type="button"
          class="secondary"
          :disabled="busy"
          data-testid="scan-pick-photos"
          @click="pickFromPhotos"
        >
          从相册选择二维码
        </button>
        <button type="button" class="text" :disabled="busy" @click="goHome">返回首页</button>
      </div>

      <p class="privacy">相机仅用于扫描登录二维码；图片只在设备本地解码，不会上传或保存。</p>
    </template>

    <template v-else-if="phase === 'confirm' || phase === 'submitting'">
      <section class="card" data-testid="scan-confirm">
        <p class="action">授权这台浏览器登录</p>

        <dl class="facts">
          <div>
            <dt>站点</dt>
            <dd data-testid="scan-origin">{{ scan?.origin || '未知' }}</dd>
          </div>
          <div>
            <dt>浏览器 / 系统</dt>
            <dd>{{ scan?.uaLabel || '未知' }}</dd>
          </div>
          <div>
            <dt>地点</dt>
            <dd>{{ scan?.region || '未知' }}</dd>
          </div>
          <div>
            <dt>发起时间</dt>
            <dd>{{ formatTime(scan?.createdAt) }}</dd>
          </div>
          <div>
            <dt>当前账号</dt>
            <dd data-testid="scan-account">{{ scan?.account.userNameMasked || '未知' }}</dd>
          </div>
        </dl>

        <div class="match">
          <span class="match-label">页面短码</span>
          <strong class="match-code" data-testid="scan-match-code">{{ scan?.matchCode }}</strong>
          <span class="match-hint">请与网页上的 6 位短码逐位核对；不一致时不要确认。</span>
        </div>

        <p class="warning">只确认你自己刚在浏览器上发起的登录。</p>

        <p v-if="expired" class="error" role="alert">二维码已过期，请让网页刷新后重新扫码。</p>
        <p v-if="error" class="error" role="alert" data-testid="scan-confirm-error">{{ error }}</p>
        <p v-if="secondsLeft > 0" class="remaining">剩余 {{ secondsLeft }} 秒</p>

        <div class="actions">
          <!-- 默认焦点在拒绝（控制器在进入 confirm 后 focus 这个 id） -->
          <button
            :id="QR_SCAN_DENY_BUTTON_ID"
            type="button"
            class="secondary"
            :disabled="busy || expired || sessionEnded"
            data-testid="scan-deny"
            @click="deny"
          >
            不是我，拒绝
          </button>
          <button
            type="button"
            class="primary"
            :disabled="busy || expired || sessionEnded"
            data-testid="scan-approve"
            @click="approve"
          >
            确认登录
          </button>
          <button type="button" class="text" :disabled="busy" @click="reset">重新扫描</button>
          <button v-if="sessionEnded" type="button" class="text" @click="goLogin">重新登录</button>
        </div>
      </section>
    </template>

    <template v-else-if="phase === 'approved'">
      <section class="card" data-testid="scan-approved">
        <h2 class="state-title">已确认，请回到网页</h2>
        <p class="hint">浏览器会在几秒内自动登录。若不是你本人操作，请立即修改密码。</p>
        <button type="button" class="secondary" @click="goHome">返回首页</button>
      </section>
    </template>

    <template v-else-if="phase === 'denied'">
      <section class="card" data-testid="scan-denied">
        <h2 class="state-title">已拒绝本次登录</h2>
        <p class="hint">网页上的登录请求不会被批准。你可以重新扫描新的二维码。</p>
        <div class="actions">
          <button type="button" class="primary" @click="reset">扫描新的二维码</button>
          <button type="button" class="secondary" @click="goHome">返回首页</button>
        </div>
      </section>
    </template>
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
  padding: 40px 20px calc(24px + env(safe-area-inset-bottom));
}

.hero {
  text-align: center;
}

.eyebrow {
  margin: 0;
  font-size: 12px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: #64748b;
}

.title {
  margin: 8px 0;
  font-size: 26px;
  font-weight: 700;
}

.subtitle {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: #94a3b8;
}

.hint,
.privacy {
  margin: 0;
  padding: 14px 16px;
  border: 1px dashed #334155;
  border-radius: 12px;
  font-size: 13px;
  line-height: 1.7;
  color: #94a3b8;
}

.privacy {
  border-style: solid;
  border-color: #1e293b;
  font-size: 12px;
  color: #64748b;
}

.card {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 20px;
  border: 1px solid #334155;
  border-radius: 16px;
  background: #1e293b;
}

.action {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: #e2e8f0;
}

.facts {
  display: grid;
  gap: 12px;
  margin: 0;
}

dt {
  margin-bottom: 3px;
  font-size: 12px;
  color: #94a3b8;
}

dd {
  margin: 0;
  font-size: 14px;
  word-break: break-all;
}

.match {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 14px;
  border-radius: 12px;
  background: #0f172a;
}

.match-label {
  font-size: 12px;
  color: #94a3b8;
}

.match-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 30px;
  letter-spacing: 0.5em;
  color: #f8fafc;
}

.match-hint {
  font-size: 11px;
  line-height: 1.5;
  color: #94a3b8;
  text-align: center;
}

.warning {
  margin: 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: #422006;
  color: #fbbf24;
  font-size: 13px;
  line-height: 1.6;
}

.remaining {
  margin: 0;
  text-align: center;
  font-size: 12px;
  color: #94a3b8;
}

.state-title {
  margin: 0;
  font-size: 20px;
}

.actions {
  display: grid;
  gap: 10px;
}

.primary,
.secondary,
.text {
  padding: 12px;
  border: 0;
  border-radius: 10px;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}

.primary {
  background: #2563eb;
  color: #eff6ff;
}

.secondary {
  background: #334155;
  color: #e2e8f0;
}

.text {
  background: transparent;
  color: #94a3b8;
  font-weight: 500;
}

.primary:disabled,
.secondary:disabled,
.text:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.error,
.info {
  margin: 0;
  padding: 10px 12px;
  border-radius: 10px;
  font-size: 13px;
  line-height: 1.6;
}

.error {
  background: #431418;
  color: #fca5a5;
}

.info {
  background: #0c2a38;
  color: #7dd3fc;
}
</style>
