<script lang="ts" setup>
import type { CSSProperties } from 'vue'
import { nextTick, onBeforeUnmount, onMounted, ref, useId } from 'vue'

/**
 * 通用 hover / focus / click popover：Teleport 到 body + fixed 定位 + 边缘钳制。
 * 交互：鼠标移入/移出（可移入面板点链接）、点击固定/关闭、Esc、点外关闭、键盘 Tab 进入面板。
 * SSR：初始 open=false 且不渲染 Teleport 内容；只在事件与 nextTick 里访问 window/document。
 */
const props = withDefaults(
  defineProps<{
    /** 无障碍名称（role=dialog 的 aria-label） */
    label: string
    /** 触发按钮的 aria-label；缺省时读可见文字 */
    triggerLabel?: string
    triggerClass?: string
    panelClass?: string
  }>(),
  { triggerLabel: undefined, triggerClass: '', panelClass: '' },
)

defineSlots<{
  trigger?: (props: { open: boolean }) => unknown
  content?: (props: { close: () => void }) => unknown
}>()

const GAP = 10
const MARGIN = 8
const OPEN_DELAY = 90
const CLOSE_DELAY = 160
/** 同一时刻只保留一个 popover：新面板打开时通知旧面板关闭（hover 打开也不会叠加）。 */
const POPOVER_OPEN_EVENT = 'w-popover:open'

const popoverId = useId()
const triggerRef = ref<HTMLButtonElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
const open = ref(false)
const pinned = ref(false)
const ready = ref(false)
const placement = ref<'top' | 'bottom'>('bottom')
const panelStyle = ref<CSSProperties>({
  position: 'fixed',
  top: '0px',
  left: '0px',
  visibility: 'hidden',
})
const arrowStyle = ref<CSSProperties>({ left: '50%' })

let openTimer: ReturnType<typeof setTimeout> | undefined
let closeTimer: ReturnType<typeof setTimeout> | undefined
let listenersOn = false
/** Esc 关闭后把焦点还给 trigger 时，避免 onTriggerFocus 立即重新打开。 */
let suppressFocusOpen = false

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

function clearTimers(): void {
  if (openTimer !== undefined) clearTimeout(openTimer)
  if (closeTimer !== undefined) clearTimeout(closeTimer)
  openTimer = undefined
  closeTimer = undefined
}

function getFocusables(): HTMLElement[] {
  const panel = panelRef.value
  if (!panel) return []
  return [
    ...panel.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ]
}

function focusFirst(): boolean {
  const first = getFocusables()[0]
  if (first) {
    first.focus()
    return true
  }
  panelRef.value?.focus()
  return false
}

function updatePosition(): void {
  const trigger = triggerRef.value
  const panel = panelRef.value
  if (!trigger || !panel || typeof window === 'undefined') return
  const rect = trigger.getBoundingClientRect()
  const panelW = panel.offsetWidth
  const panelH = panel.offsetHeight
  const vw = window.innerWidth
  const vh = window.innerHeight
  let left = rect.left + rect.width / 2 - panelW / 2
  left = clamp(left, MARGIN, vw - panelW - MARGIN)
  let top = rect.bottom + GAP
  let nextPlacement: 'top' | 'bottom' = 'bottom'
  if (top + panelH > vh - MARGIN && rect.top - GAP - panelH >= MARGIN) {
    top = rect.top - GAP - panelH
    nextPlacement = 'top'
  }
  top = clamp(top, MARGIN, vh - panelH - MARGIN)
  placement.value = nextPlacement
  const arrowLeft = clamp(rect.left + rect.width / 2 - left, 14, panelW - 14)
  panelStyle.value = {
    position: 'fixed',
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    visibility: 'visible',
  }
  arrowStyle.value = { left: `${Math.round(arrowLeft)}px` }
  ready.value = true
}

function onDocPointerDown(event: PointerEvent): void {
  const target = event.target as Node | null
  if (!target) return
  if (triggerRef.value?.contains(target) || panelRef.value?.contains(target)) return
  hide()
}

function onDocKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  event.preventDefault()
  hide(true)
}

function onDocFocusIn(event: FocusEvent): void {
  const target = event.target as Node | null
  if (!target) return
  if (triggerRef.value?.contains(target) || panelRef.value?.contains(target)) return
  hide()
}

function onViewportChange(): void {
  updatePosition()
}

function attachGlobalListeners(): void {
  if (listenersOn || typeof document === 'undefined' || typeof window === 'undefined') return
  listenersOn = true
  document.addEventListener('pointerdown', onDocPointerDown, true)
  document.addEventListener('keydown', onDocKeydown, true)
  document.addEventListener('focusin', onDocFocusIn, true)
  window.addEventListener('scroll', onViewportChange, true)
  window.addEventListener('resize', onViewportChange)
}

function detachGlobalListeners(): void {
  if (!listenersOn || typeof document === 'undefined' || typeof window === 'undefined') return
  listenersOn = false
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  document.removeEventListener('keydown', onDocKeydown, true)
  document.removeEventListener('focusin', onDocFocusIn, true)
  window.removeEventListener('scroll', onViewportChange, true)
  window.removeEventListener('resize', onViewportChange)
}

function show(): void {
  clearTimers()
  if (open.value) return
  ready.value = false
  open.value = true
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(POPOVER_OPEN_EVENT, { detail: { id: popoverId } }))
  }
  void nextTick(() => {
    if (!open.value) return
    updatePosition()
    attachGlobalListeners()
  })
}

function hide(restoreFocus = false): void {
  clearTimers()
  detachGlobalListeners()
  if (!open.value) return
  open.value = false
  pinned.value = false
  ready.value = false
  panelStyle.value = { position: 'fixed', top: '0px', left: '0px', visibility: 'hidden' }
  if (restoreFocus) {
    suppressFocusOpen = true
    triggerRef.value?.focus()
    queueMicrotask(() => {
      suppressFocusOpen = false
    })
  }
}

function close(): void {
  hide()
}

function scheduleOpen(): void {
  clearTimers()
  openTimer = setTimeout(() => {
    openTimer = undefined
    show()
  }, OPEN_DELAY)
}

function scheduleClose(): void {
  if (pinned.value) return
  clearTimers()
  closeTimer = setTimeout(() => {
    closeTimer = undefined
    hide()
  }, CLOSE_DELAY)
}

function onTriggerClick(event: MouseEvent): void {
  clearTimers()
  if (open.value && pinned.value) {
    hide()
    return
  }
  pinned.value = true
  show()
  if (event.detail === 0) {
    void nextTick(() => focusFirst())
  }
}

function onTriggerPointerEnter(event: PointerEvent): void {
  if (event.pointerType === 'touch') return
  clearTimers()
  if (!open.value) scheduleOpen()
}

function onTriggerPointerLeave(event: PointerEvent): void {
  if (event.pointerType === 'touch') return
  scheduleClose()
}

function onTriggerFocus(): void {
  clearTimers()
  if (suppressFocusOpen) return
  if (!open.value) show()
}

function onTriggerKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    if (open.value) {
      event.preventDefault()
      hide(true)
    }
    return
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    pinned.value = true
    if (!open.value) show()
    void nextTick(() => focusFirst())
    return
  }
  if (event.key === 'Tab' && open.value) {
    const first = getFocusables()[0]
    if (first) {
      event.preventDefault()
      first.focus()
    }
  }
}

function onPanelPointerEnter(): void {
  clearTimers()
}

function onPanelPointerLeave(event: PointerEvent): void {
  if (event.pointerType === 'touch') return
  scheduleClose()
}

function onPanelKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    hide(true)
    return
  }
  if (event.key !== 'Tab') return
  const focusables = getFocusables()
  if (focusables.length === 0) {
    event.preventDefault()
    triggerRef.value?.focus()
    return
  }
  const active = document.activeElement as HTMLElement | null
  const index = active ? focusables.indexOf(active) : -1
  if (event.shiftKey && index <= 0) {
    event.preventDefault()
    triggerRef.value?.focus()
  } else if (!event.shiftKey && index === focusables.length - 1) {
    event.preventDefault()
    triggerRef.value?.focus()
  }
}

function onPanelClick(event: MouseEvent): void {
  const target = event.target as HTMLElement | null
  if (target?.closest('a[href]')) hide()
}

function onOtherPopoverOpen(event: Event): void {
  const id = (event as CustomEvent<{ id?: string }>).detail?.id
  if (id !== popoverId && open.value) hide()
}

onMounted(() => {
  window.addEventListener(POPOVER_OPEN_EVENT, onOtherPopoverOpen)
})

onBeforeUnmount(() => {
  clearTimers()
  detachGlobalListeners()
  window.removeEventListener(POPOVER_OPEN_EVENT, onOtherPopoverOpen)
})
</script>

<template>
  <span class="w-pop" :class="{ 'is-open': open, 'is-ready': ready }">
    <button
      ref="triggerRef"
      type="button"
      class="w-pop-trigger"
      :class="props.triggerClass"
      :aria-expanded="open"
      :aria-controls="open ? popoverId : undefined"
      aria-haspopup="dialog"
      :aria-label="props.triggerLabel"
      @click="onTriggerClick"
      @pointerenter="onTriggerPointerEnter"
      @pointerleave="onTriggerPointerLeave"
      @focus="onTriggerFocus"
      @keydown="onTriggerKeydown"
    >
      <slot name="trigger" :open="open" />
    </button>
    <Teleport to="body">
      <div
        v-if="open"
        :id="popoverId"
        ref="panelRef"
        class="w-pop-panel"
        :class="[props.panelClass, `is-${placement}`]"
        role="dialog"
        :aria-label="props.label"
        tabindex="-1"
        :style="panelStyle"
        @pointerenter="onPanelPointerEnter"
        @pointerleave="onPanelPointerLeave"
        @keydown="onPanelKeydown"
        @click="onPanelClick"
      >
        <span class="w-pop-arrow" :style="arrowStyle" aria-hidden="true" />
        <div class="w-pop-scroll">
          <slot name="content" :close="close" />
        </div>
      </div>
    </Teleport>
  </span>
</template>
