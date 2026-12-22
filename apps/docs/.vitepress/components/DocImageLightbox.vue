<script setup lang="ts">
import { useRoute } from 'vitepress'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

/**
 * 文档截图 lightbox：全局事件委托，不改 markdown。
 * 覆盖 `.vp-doc` 内 markdown 图片与原始 `<img>`（含 figure 画廊）；小图标/badge、`.no-zoom`、
 * `a[href]` 内图片（保留链接跳转）与 Mermaid 容器不参与。可放大图自动加 `data-doc-zoomable` /
 * cursor:zoom-in / role=button / aria-label，支持 Enter/Space 打开。点击后渲染 Teleport 到 body 的
 * dialog：缩放 / 1:1 / 适应 / 拖拽平移 / 双击切换 / 滚轮 / 原生全屏 / Esc·遮罩·关闭按钮 /
 * 锁定滚动 / 焦点圈定 / 路由切换自动关闭。
 */

interface LightboxItem {
  src: string
  alt: string
  naturalWidth: number
  naturalHeight: number
}

/**
 * 判定阈值（px，长边/短边分别判）。小图标、badge、行内 logo 的长边或短边都小（如 64×64、120×28）；
 * 文档里的 149×321 小程序截图、91×197 缩略图是有效内容，按「长边 ≥160 且短边 ≥80」保留而不是误杀。
 * 渲染尺寸再兜底：被 CSS 压成 tiny 缩略图（长边 <80 或短边 <24）的图不参与。
 */
const MIN_NATURAL_LONG_SIDE = 160
const MIN_NATURAL_SHORT_SIDE = 80
const MIN_RENDERED_LONG_SIDE = 80
const MIN_RENDERED_SHORT_SIDE = 24

const MIN_SCALE = 0.5
const MAX_SCALE = 8
const ZOOM_STEP = 1.25

/** 这些祖先下的图片不参与 lightbox：自己 / Mermaid / 显式 opt-out / 链接内（保留跳转）。 */
const EXCLUDED_ANCESTOR_SELECTOR = [
  '.doc-lightbox',
  '.mermaid-container',
  '[data-no-zoom]',
  '.no-zoom',
  '[data-no-lightbox]',
  'a[href]',
].join(', ')

const FOCUSABLE_SELECTOR = 'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'

const route = useRoute()

const open = ref(false)
const item = ref<LightboxItem | null>(null)
const scale = ref(1)
const offsetX = ref(0)
const offsetY = ref(0)
const dragging = ref(false)
const loading = ref(false)
const failed = ref(false)
const isFullscreen = ref(false)
const fullscreenSupported = ref(true)

const rootRef = ref<HTMLDivElement | null>(null)
const stageRef = ref<HTMLDivElement | null>(null)
const imageRef = ref<HTMLImageElement | null>(null)

const zoomPercent = computed(() => `${Math.round(scale.value * 100)}%`)
const caption = computed(() => item.value?.alt?.trim() || '图片预览')
const imageTransform = computed(
  () =>
    `translate3d(${Math.round(offsetX.value)}px, ${Math.round(offsetY.value)}px, 0) scale(${scale.value})`,
)

let lastFocused: HTMLElement | null = null
let scanTimer: ReturnType<typeof setTimeout> | undefined
let observer: MutationObserver | undefined
let drag: {
  pointerId: number
  startX: number
  startY: number
  originX: number
  originY: number
} | null = null
let suppressBackdropClick = false

// ── 可放大图片的判定 + 标记 ────────────────────────────────────────────────

function isZoomableImage(img: HTMLImageElement): boolean {
  if (!img.isConnected || !img.closest('.vp-doc')) return false
  if (img.closest(EXCLUDED_ANCESTOR_SELECTOR)) return false
  if (img.getAttribute('role') === 'presentation' || img.getAttribute('aria-hidden') === 'true') {
    return false
  }
  // 懒加载未完成 / 加载失败：先不标；图片 load 后会重新扫描。
  if (!img.naturalWidth || !img.naturalHeight) return false
  const naturalLong = Math.max(img.naturalWidth, img.naturalHeight)
  const naturalShort = Math.min(img.naturalWidth, img.naturalHeight)
  if (naturalLong < MIN_NATURAL_LONG_SIDE || naturalShort < MIN_NATURAL_SHORT_SIDE) return false
  const rect = img.getBoundingClientRect()
  const renderedLong = Math.max(rect.width, rect.height)
  const renderedShort = Math.min(rect.width, rect.height)
  if (renderedLong < MIN_RENDERED_LONG_SIDE || renderedShort < MIN_RENDERED_SHORT_SIDE) {
    return false
  }
  return true
}

function markZoomable(img: HTMLImageElement): void {
  if (img.dataset.docZoomable === 'true') return
  img.dataset.docZoomable = 'true'
  // 键盘可达：只有原本没有这些属性的图片才补，卸载时按标记还原。
  if (!img.hasAttribute('tabindex')) {
    img.tabIndex = 0
    img.dataset.docZoomableTabindex = '1'
  }
  if (!img.hasAttribute('role')) {
    img.setAttribute('role', 'button')
    img.dataset.docZoomableRole = '1'
  }
  if (!img.hasAttribute('aria-label')) {
    img.setAttribute('aria-label', `放大查看图片：${img.alt || '未命名图片'}`)
    img.dataset.docZoomableLabel = '1'
  }
}

function unmarkZoomable(img: HTMLImageElement): void {
  if (img.dataset.docZoomable !== 'true') return
  if (img.dataset.docZoomableTabindex === '1') img.removeAttribute('tabindex')
  if (img.dataset.docZoomableRole === '1') img.removeAttribute('role')
  if (img.dataset.docZoomableLabel === '1') img.removeAttribute('aria-label')
  delete img.dataset.docZoomable
  delete img.dataset.docZoomableTabindex
  delete img.dataset.docZoomableRole
  delete img.dataset.docZoomableLabel
}

function syncZoomableImages(): void {
  if (typeof document === 'undefined') return
  document.querySelectorAll<HTMLImageElement>('.vp-doc img').forEach((img) => {
    if (isZoomableImage(img)) markZoomable(img)
    else unmarkZoomable(img)
  })
}

function scheduleScan(): void {
  if (scanTimer) return
  scanTimer = setTimeout(() => {
    scanTimer = undefined
    syncZoomableImages()
  }, 120)
}

function clearAllZoomableMarks(): void {
  document.querySelectorAll<HTMLImageElement>('img[data-doc-zoomable="true"]').forEach((img) => {
    unmarkZoomable(img)
  })
}

// ── 滚动锁 / 焦点 ──────────────────────────────────────────────────────────

function lockScroll(): void {
  document.documentElement.classList.add('doc-lightbox-open')
}

function unlockScroll(): void {
  document.documentElement.classList.remove('doc-lightbox-open')
}

function focusRoot(): void {
  const root = rootRef.value
  if (!root) return
  try {
    root.focus({ preventScroll: true })
  } catch {
    root.focus()
  }
}

function trapFocus(event: KeyboardEvent): void {
  const root = rootRef.value
  if (!root) return
  const nodes = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  )
  if (nodes.length === 0) {
    event.preventDefault()
    focusRoot()
    return
  }
  const first = nodes[0]
  const last = nodes[nodes.length - 1]
  if (!first || !last) {
    event.preventDefault()
    focusRoot()
    return
  }
  const active = document.activeElement as HTMLElement | null
  if (event.shiftKey) {
    if (active === first || active === root || !active || !root.contains(active)) {
      event.preventDefault()
      last.focus()
    }
  } else if (active === last) {
    event.preventDefault()
    first.focus()
  }
}

// ── 打开 / 关闭 ────────────────────────────────────────────────────────────

function findImageFromEvent(event: Event): HTMLImageElement | null {
  const target = event.target
  if (!(target instanceof Element)) return null
  if (target instanceof HTMLImageElement) return target
  return target.closest('picture')?.querySelector('img') ?? null
}

function openLightbox(img: HTMLImageElement): void {
  const src = img.currentSrc || img.src
  if (!src) return
  lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null
  item.value = {
    src,
    alt: img.alt || '',
    naturalWidth: img.naturalWidth,
    naturalHeight: img.naturalHeight,
  }
  scale.value = 1
  offsetX.value = 0
  offsetY.value = 0
  loading.value = true
  failed.value = false
  open.value = true
  lockScroll()
  void nextTick(() => {
    focusRoot()
    // 缓存命中时 load 可能早于监听器生效，这里补一次。
    if (imageRef.value?.complete) onImageLoad()
  })
}

function closeLightbox(): void {
  if (!open.value) return
  const fsEl = document.fullscreenElement
  if (fsEl && rootRef.value && (fsEl === rootRef.value || rootRef.value.contains(fsEl))) {
    const exit = document.exitFullscreen?.()
    exit?.catch(() => {})
  }
  isFullscreen.value = false
  open.value = false
  item.value = null
  loading.value = false
  failed.value = false
  dragging.value = false
  drag = null
  unlockScroll()
  const target = lastFocused
  lastFocused = null
  void nextTick(() => {
    if (target?.isConnected) {
      try {
        target.focus({ preventScroll: true })
      } catch {
        target.focus()
      }
    }
  })
}

function onDocumentClick(event: MouseEvent): void {
  if (open.value) return
  if (event.defaultPrevented) return
  // 保留中键 / Ctrl+点击等原生行为（新标签打开图片等）。
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return
  }
  const img = findImageFromEvent(event)
  if (!img || !isZoomableImage(img)) return
  event.preventDefault()
  event.stopPropagation()
  openLightbox(img)
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && open.value) {
    event.preventDefault()
    closeLightbox()
    return
  }
  if (open.value) return
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
  const target = event.target
  if (!(target instanceof HTMLImageElement) || target.dataset.docZoomable !== 'true') return
  if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
    event.preventDefault()
    openLightbox(target)
  }
}

function onDocumentLoad(event: Event): void {
  if (event.target instanceof HTMLImageElement) scheduleScan()
}

// ── 缩放 / 平移 ────────────────────────────────────────────────────────────

function clamp(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value))
}

function roundScale(value: number): number {
  return Math.round(value * 100) / 100
}

function setScale(next: number): void {
  const clamped = roundScale(clamp(next))
  scale.value = clamped
  if (clamped <= 1) {
    offsetX.value = 0
    offsetY.value = 0
  }
}

function zoomIn(): void {
  setScale(scale.value * ZOOM_STEP)
}

function zoomOut(): void {
  setScale(scale.value / ZOOM_STEP)
}

function resetView(): void {
  scale.value = 1
  offsetX.value = 0
  offsetY.value = 0
}

/** 1:1 = 自然像素尺寸；相对「适应窗口」时的显示宽度换算缩放比。 */
function getOneToOneScale(): number {
  const img = imageRef.value
  const natural = img?.naturalWidth || item.value?.naturalWidth || 0
  const layoutWidth = img?.offsetWidth || img?.clientWidth || 0
  if (!natural || !layoutWidth) return 1
  return natural / layoutWidth
}

function actualSize(): void {
  scale.value = roundScale(clamp(getOneToOneScale()))
  offsetX.value = 0
  offsetY.value = 0
}

function toggleZoom(): void {
  if (scale.value > 1.01) {
    resetView()
    return
  }
  const oneToOne = getOneToOneScale()
  setScale(oneToOne > 1.1 ? oneToOne : 2)
  offsetX.value = 0
  offsetY.value = 0
}

function onWheel(event: WheelEvent): void {
  if (!open.value || failed.value) return
  event.preventDefault()
  const stage = stageRef.value
  if (!stage) return
  const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12
  const next = roundScale(clamp(scale.value * factor))
  if (next === scale.value) return
  // 以指针为锚点缩放：保持指针下的图像内容不动。
  const rect = stage.getBoundingClientRect()
  const px = event.clientX - (rect.left + rect.width / 2)
  const py = event.clientY - (rect.top + rect.height / 2)
  const ratio = next / scale.value
  offsetX.value = px - (px - offsetX.value) * ratio
  offsetY.value = py - (py - offsetY.value) * ratio
  scale.value = next
  if (next <= 1) {
    offsetX.value = 0
    offsetY.value = 0
  }
}

function onPointerDown(event: PointerEvent): void {
  if (!open.value || event.button !== 0) return
  if (scale.value <= 1.01) return
  const stage = stageRef.value
  if (!stage) return
  drag = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    originX: offsetX.value,
    originY: offsetY.value,
  }
  dragging.value = true
  try {
    stage.setPointerCapture(event.pointerId)
  } catch {
    /* 某些环境不支持 pointer capture，退化为普通 pointermove */
  }
  event.preventDefault()
}

function onPointerMove(event: PointerEvent): void {
  if (!drag || event.pointerId !== drag.pointerId) return
  offsetX.value = drag.originX + (event.clientX - drag.startX)
  offsetY.value = drag.originY + (event.clientY - drag.startY)
}

function endDrag(event?: PointerEvent): void {
  if (!drag) return
  const moved =
    Math.abs((event?.clientX ?? drag.startX) - drag.startX) +
      Math.abs((event?.clientY ?? drag.startY) - drag.startY) >
    3
  const stage = stageRef.value
  if (stage && event) {
    try {
      if (stage.hasPointerCapture?.(event.pointerId)) stage.releasePointerCapture(event.pointerId)
    } catch {
      /* ignore */
    }
  }
  drag = null
  dragging.value = false
  if (moved) {
    // 拖拽结束后的 click 不算「点遮罩」。
    suppressBackdropClick = true
    setTimeout(() => {
      suppressBackdropClick = false
    }, 0)
  }
}

function onStageClick(event: MouseEvent): void {
  const target = event.target as HTMLElement | null
  if (target !== stageRef.value) return
  if (suppressBackdropClick) {
    suppressBackdropClick = false
    return
  }
  closeLightbox()
}

function onDoubleClick(event: MouseEvent): void {
  if (!open.value || failed.value) return
  const target = event.target as HTMLElement | null
  if (target?.closest('button')) return
  toggleZoom()
}

function panBy(dx: number, dy: number): void {
  if (scale.value <= 1.01) return
  offsetX.value += dx
  offsetY.value += dy
}

// ── 全屏 ───────────────────────────────────────────────────────────────────

function toggleFullscreen(): void {
  const root = rootRef.value
  if (!root) return
  if (document.fullscreenElement) {
    const exit = document.exitFullscreen?.()
    exit?.catch(() => {})
    return
  }
  const request =
    root.requestFullscreen?.bind(root) ??
    (
      root as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> }
    ).webkitRequestFullscreen?.bind(root)
  if (!request) return
  try {
    const result = request()
    if (result && typeof result.catch === 'function') result.catch(() => {})
  } catch {
    /* 浏览器拒绝全屏（权限 / 策略）时保持窗口内预览 */
  }
}

function onFullscreenChange(): void {
  isFullscreen.value = document.fullscreenElement === rootRef.value
}

// ── 图片加载 ───────────────────────────────────────────────────────────────

function onImageLoad(): void {
  loading.value = false
  failed.value = false
  const img = imageRef.value
  if (img && item.value) {
    if (img.naturalWidth) item.value.naturalWidth = img.naturalWidth
    if (img.naturalHeight) item.value.naturalHeight = img.naturalHeight
  }
}

function onImageError(): void {
  loading.value = false
  failed.value = true
}

// ── 键盘（dialog 内） ──────────────────────────────────────────────────────

function onKeydown(event: KeyboardEvent): void {
  if (!open.value) return
  if (event.key === 'Tab') {
    trapFocus(event)
    return
  }
  if (event.altKey || event.ctrlKey || event.metaKey) return
  const key = event.key
  if (key === '+' || key === '=') {
    event.preventDefault()
    zoomIn()
  } else if (key === '-' || key === '_') {
    event.preventDefault()
    zoomOut()
  } else if (key === '0') {
    event.preventDefault()
    resetView()
  } else if (key === '1') {
    event.preventDefault()
    actualSize()
  } else if (key === 'f' || key === 'F') {
    if (fullscreenSupported.value) {
      event.preventDefault()
      toggleFullscreen()
    }
  } else if (key === 'ArrowLeft') {
    event.preventDefault()
    panBy(60, 0)
  } else if (key === 'ArrowRight') {
    event.preventDefault()
    panBy(-60, 0)
  } else if (key === 'ArrowUp') {
    event.preventDefault()
    panBy(0, 60)
  } else if (key === 'ArrowDown') {
    event.preventDefault()
    panBy(0, -60)
  }
}

// ── 生命周期 ───────────────────────────────────────────────────────────────

watch(
  () => route.path,
  () => {
    closeLightbox()
    scheduleScan()
  },
)

onMounted(() => {
  fullscreenSupported.value =
    document.fullscreenEnabled !== false ||
    typeof (document.documentElement as HTMLElement & { webkitRequestFullscreen?: unknown })
      .webkitRequestFullscreen === 'function'

  document.addEventListener('click', onDocumentClick, true)
  document.addEventListener('keydown', onDocumentKeydown)
  document.addEventListener('load', onDocumentLoad, true)
  document.addEventListener('fullscreenchange', onFullscreenChange)
  window.addEventListener('resize', scheduleScan)
  window.addEventListener('load', scheduleScan)

  if (typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === 'childList' && mutation.addedNodes.length > 0) {
          scheduleScan()
          break
        }
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
  }

  scheduleScan()
})

onBeforeUnmount(() => {
  closeLightbox()
  document.removeEventListener('click', onDocumentClick, true)
  document.removeEventListener('keydown', onDocumentKeydown)
  document.removeEventListener('load', onDocumentLoad, true)
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  window.removeEventListener('resize', scheduleScan)
  window.removeEventListener('load', scheduleScan)
  observer?.disconnect()
  observer = undefined
  if (scanTimer) {
    clearTimeout(scanTimer)
    scanTimer = undefined
  }
  unlockScroll()
  clearAllZoomableMarks()
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open && item"
      ref="rootRef"
      class="doc-lightbox"
      role="dialog"
      aria-modal="true"
      :aria-label="`图片预览：${caption}`"
      tabindex="-1"
      @keydown="onKeydown"
    >
      <div class="doc-lightbox__backdrop" aria-hidden="true" />

      <div class="doc-lightbox__bar" role="toolbar" aria-label="图片预览工具栏">
        <button
          type="button"
          class="doc-lightbox__btn"
          title="缩小（-）"
          aria-label="缩小"
          @click="zoomOut"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <line x1="8" y1="11" x2="14" y2="11" />
            <line x1="20" y1="20" x2="16" y2="16" />
          </svg>
        </button>
        <span class="doc-lightbox__zoom" aria-live="polite" aria-label="当前缩放比例">
          {{ zoomPercent }}
        </span>
        <button
          type="button"
          class="doc-lightbox__btn"
          title="放大（+）"
          aria-label="放大"
          @click="zoomIn"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <line x1="8" y1="11" x2="14" y2="11" />
            <line x1="11" y1="8" x2="11" y2="14" />
            <line x1="20" y1="20" x2="16" y2="16" />
          </svg>
        </button>

        <span class="doc-lightbox__sep" aria-hidden="true" />

        <button
          type="button"
          class="doc-lightbox__btn doc-lightbox__btn--text"
          title="原始尺寸（1）"
          aria-label="按原始尺寸查看"
          @click="actualSize"
        >
          1:1
        </button>
        <button
          type="button"
          class="doc-lightbox__btn doc-lightbox__btn--text"
          title="适应窗口（0）"
          aria-label="适应窗口"
          @click="resetView"
        >
          适应
        </button>

        <span v-if="fullscreenSupported" class="doc-lightbox__sep" aria-hidden="true" />

        <button
          v-if="fullscreenSupported"
          type="button"
          class="doc-lightbox__btn"
          :title="isFullscreen ? '退出全屏（f）' : '全屏（f）'"
          :aria-label="isFullscreen ? '退出全屏' : '全屏查看'"
          :aria-pressed="isFullscreen"
          @click="toggleFullscreen"
        >
          <svg v-if="!isFullscreen" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
          </svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true">
            <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
          </svg>
        </button>

        <button
          type="button"
          class="doc-lightbox__btn doc-lightbox__btn--close"
          title="关闭（Esc）"
          aria-label="关闭图片预览"
          @click="closeLightbox"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <line x1="6" y1="6" x2="18" y2="18" />
            <line x1="18" y1="6" x2="6" y2="18" />
          </svg>
        </button>
      </div>

      <div
        ref="stageRef"
        class="doc-lightbox__stage"
        :class="{ 'is-zoomed': scale > 1.01, 'is-dragging': dragging }"
        @click="onStageClick"
        @dblclick="onDoubleClick"
        @wheel="onWheel"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="endDrag"
        @pointercancel="endDrag"
      >
        <div
          v-if="loading && !failed"
          class="doc-lightbox__spinner"
          role="status"
          aria-label="图片加载中"
        />
        <img
          ref="imageRef"
          class="doc-lightbox__image"
          :class="{ 'is-ready': !loading && !failed, 'is-failed': failed }"
          :src="item.src"
          :alt="item.alt || caption"
          draggable="false"
          decoding="async"
          :style="{ transform: imageTransform }"
          @load="onImageLoad"
          @error="onImageError"
          @dragstart.prevent
        />
        <div v-if="failed" class="doc-lightbox__error" role="alert">
          <p class="doc-lightbox__error-title">图片加载失败</p>
          <p class="doc-lightbox__error-src">{{ item.src }}</p>
        </div>
      </div>

      <div class="doc-lightbox__footer">
        <p class="doc-lightbox__caption">{{ caption }}</p>
        <p class="doc-lightbox__hint">滚轮缩放 · 双击放大/还原 · 放大后拖拽平移 · Esc 关闭</p>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.doc-lightbox {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  flex-direction: column;
  color: #fff;
  background: rgba(6, 8, 12, 0.92);
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
  outline: none;
  user-select: none;
  -webkit-user-select: none;
  overscroll-behavior: contain;
  touch-action: none;
}

.doc-lightbox:fullscreen {
  inset: 0;
  width: 100%;
  height: 100%;
  background: #06080c;
}

.doc-lightbox__backdrop {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background:
    radial-gradient(1200px 600px at 50% 40%, rgba(255, 255, 255, 0.06), transparent 70%),
    radial-gradient(800px 400px at 50% 110%, rgba(0, 0, 0, 0.35), transparent 70%);
}

.doc-lightbox__bar {
  position: relative;
  z-index: 3;
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 4px;
  max-width: calc(100vw - 24px);
  margin: 14px auto 8px;
  padding: 6px 8px;
  color: var(--vp-c-text-1);
  background: color-mix(in srgb, var(--vp-c-bg-elv) 92%, transparent);
  border: 1px solid var(--vp-c-divider);
  border-radius: 14px;
  box-shadow: var(--vp-shadow-4);
}

.doc-lightbox__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 36px;
  height: 36px;
  padding: 0 8px;
  color: inherit;
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 9px;
  transition:
    color 0.18s ease,
    background-color 0.18s ease,
    border-color 0.18s ease;
}

.doc-lightbox__btn:hover {
  color: var(--vp-c-brand-1);
  background: var(--vp-c-default-soft);
}

.doc-lightbox__btn:focus-visible {
  outline: 2px solid var(--vp-c-brand-2);
  outline-offset: 1px;
}

.doc-lightbox__btn svg {
  width: 19px;
  height: 19px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.doc-lightbox__btn--text {
  padding: 0 10px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
}

.doc-lightbox__btn--close {
  margin-left: 2px;
  color: var(--vp-c-text-2);
}

.doc-lightbox__btn--close:hover {
  color: var(--vp-c-danger-1);
  background: var(--vp-c-danger-soft);
}

.doc-lightbox__zoom {
  min-width: 52px;
  padding: 0 4px;
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-align: center;
}

.doc-lightbox__sep {
  width: 1px;
  height: 20px;
  margin: 0 4px;
  background: var(--vp-c-divider);
}

.doc-lightbox__stage {
  position: relative;
  z-index: 2;
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  justify-content: center;
  min-height: 0;
  padding: 6px 20px 4px;
  overflow: hidden;
  touch-action: none;
}

.doc-lightbox__stage.is-zoomed {
  cursor: grab;
}

.doc-lightbox__stage.is-dragging {
  cursor: grabbing;
}

.doc-lightbox__image {
  display: block;
  width: auto;
  height: auto;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  border-radius: 6px;
  box-shadow: 0 24px 80px rgba(0, 0, 0, 0.55);
  transform-origin: center center;
  will-change: transform;
  transition:
    transform 0.18s ease,
    opacity 0.18s ease;
  -webkit-user-drag: none;
}

.doc-lightbox__image.is-ready {
  opacity: 1;
}

.doc-lightbox__image:not(.is-ready) {
  opacity: 0;
}

.doc-lightbox__stage.is-dragging .doc-lightbox__image {
  transition: opacity 0.18s ease;
}

.doc-lightbox__spinner {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 34px;
  height: 34px;
  margin: -17px 0 0 -17px;
  border: 3px solid rgba(255, 255, 255, 0.28);
  border-top-color: #fff;
  border-radius: 50%;
  animation: doc-lightbox-spin 0.8s linear infinite;
}

@keyframes doc-lightbox-spin {
  to {
    transform: rotate(360deg);
  }
}

.doc-lightbox__error {
  position: absolute;
  left: 50%;
  bottom: 16px;
  max-width: min(88vw, 720px);
  padding: 10px 16px;
  color: #fff;
  font-size: 13px;
  text-align: center;
  background: rgba(120, 20, 20, 0.86);
  border: 1px solid rgba(255, 130, 130, 0.45);
  border-radius: 10px;
  transform: translateX(-50%);
}

.doc-lightbox__error-title {
  font-weight: 600;
}

.doc-lightbox__error-src {
  margin-top: 4px;
  overflow-wrap: anywhere;
  font-family: var(--vp-font-family-mono);
  font-size: 11px;
  opacity: 0.8;
}

.doc-lightbox__footer {
  position: relative;
  z-index: 3;
  flex: 0 0 auto;
  padding: 10px 24px 16px;
  text-align: center;
  pointer-events: none;
}

.doc-lightbox__caption {
  max-width: min(92vw, 1100px);
  margin: 0 auto;
  overflow: hidden;
  color: rgba(255, 255, 255, 0.94);
  font-size: 13.5px;
  line-height: 1.55;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}

.doc-lightbox__hint {
  margin-top: 4px;
  color: rgba(255, 255, 255, 0.5);
  font-size: 11.5px;
  line-height: 1.5;
}

@media (max-width: 640px) {
  .doc-lightbox__bar {
    gap: 2px;
    margin-top: 8px;
    padding: 4px 6px;
    border-radius: 12px;
  }

  .doc-lightbox__btn {
    min-width: 34px;
    height: 34px;
    padding: 0 6px;
    font-size: 12px;
  }

  .doc-lightbox__btn svg {
    width: 17px;
    height: 17px;
  }

  .doc-lightbox__zoom {
    min-width: 44px;
    font-size: 11px;
  }

  .doc-lightbox__sep {
    margin: 0 2px;
  }

  .doc-lightbox__stage {
    padding: 4px 8px 2px;
  }

  .doc-lightbox__footer {
    padding: 8px 12px 12px;
  }

  .doc-lightbox__caption {
    font-size: 12.5px;
  }

  .doc-lightbox__hint {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .doc-lightbox__image {
    transition: none;
  }

  .doc-lightbox__spinner {
    animation-duration: 2.4s;
  }
}
</style>

<style>
/* 全局（非 scoped）：由事件委托 + 标记控制的 cursor / hover / 滚动锁。 */
html.doc-lightbox-open,
html.doc-lightbox-open body {
  overflow: hidden !important;
}

.vp-doc img[data-doc-zoomable='true'] {
  cursor: zoom-in;
  transition:
    filter 0.16s ease,
    box-shadow 0.16s ease;
}

.vp-doc img[data-doc-zoomable='true']:hover {
  filter: brightness(1.04);
  box-shadow: 0 0 0 2px var(--vp-c-brand-2);
}

.vp-doc img[data-doc-zoomable='true']:focus-visible {
  outline: 2px solid var(--vp-c-brand-2);
  outline-offset: 2px;
}
</style>
