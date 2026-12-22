import { createMermaidRenderer } from 'vitepress-mermaid-renderer'

/**
 * 文档站 Mermaid 交互式初始化（供 theme/index.ts 调用）。
 * 非 static 交互模式 + 显式 setToolbar（全屏按钮必须显式 enabled）；全屏走 dialog 模式并由 media.css 铺满视口；
 * 按 SVG viewBox 比例写 --doc-mermaid-w/-h，取消插件 20rem/50vh 压缩（宽图撑满、长图可读）；
 * 主题切换由调用方再次调用 initDocMermaid(isDark) → singleton 合并 config 并触发已挂载图表重绘。
 * 用法：const initMermaid = () => initDocMermaid(isDark.value)；nextTick(initMermaid)；watch(isDark, initMermaid)。
 */

export type DocMermaidTheme = 'forest' | 'dark'

/**
 * 工具栏：桌面 / 移动 / 全屏三套都显式启用缩放、重置、复制、全屏与百分比读数。
 * 插件默认 fullscreen 只开 toggleFullscreen，这里按需打开全部按钮；`download` 仍关闭
 * （canvas 导出对 foreignObject 标签不稳定，不纳入文档站工具栏）。
 * i18n 文案对齐中文站点；`showLanguageLabel: false` 去掉代码块右上角的 mermaid 角标。
 */
const DOC_MERMAID_TOOLBAR = {
  showLanguageLabel: false,
  fullscreenMode: 'dialog',
  i18n: {
    tooltips: {
      zoomIn: '放大',
      zoomOut: '缩小',
      resetView: '重置视图',
      copyCode: '复制 Mermaid 源码',
      copyCodeCopied: '已复制',
      download: '下载图表',
      toggleFullscreen: '全屏查看',
      renderErrorText: 'Mermaid 图表渲染失败',
      toggleErrorDetailsText: '查看错误详情',
      toggleErrorDetailsHideText: '收起错误详情',
      toggleToolbarExpand: '展开工具栏',
      toggleToolbarCollapse: '收起工具栏',
    },
  },
  desktop: {
    zoomIn: 'enabled',
    zoomOut: 'enabled',
    resetView: 'enabled',
    copyCode: 'enabled',
    toggleFullscreen: 'enabled',
    download: 'disabled',
    toggleToolbar: 'disabled',
    zoomLevel: 'enabled',
    collapsed: 'expanded',
    positions: { vertical: 'bottom', horizontal: 'right' },
  },
  mobile: {
    zoomIn: 'enabled',
    zoomOut: 'enabled',
    resetView: 'enabled',
    copyCode: 'enabled',
    toggleFullscreen: 'enabled',
    download: 'disabled',
    toggleToolbar: 'disabled',
    zoomLevel: 'enabled',
    collapsed: 'expanded',
    positions: { vertical: 'bottom', horizontal: 'right' },
  },
  fullscreen: {
    zoomIn: 'enabled',
    zoomOut: 'enabled',
    resetView: 'enabled',
    copyCode: 'enabled',
    toggleFullscreen: 'enabled',
    download: 'disabled',
    toggleToolbar: 'disabled',
    zoomLevel: 'enabled',
    collapsed: 'expanded',
    positions: { vertical: 'top', horizontal: 'right' },
  },
} as const

// ── 图表尺寸（容器宽高）────────────────────────────────────────────────────

/** 小图最多按自然尺寸放大 10%，避免 2K 宽屏上一张 4 节点小图被拉成整屏巨图。 */
const MAX_UPSCALE = 1.1
/** 长图允许超过一屏（页面可滚动阅读），否则会被压成细条；上限兜底避免极端高度。 */
const MIN_HEIGHT_CAP = 560
const MAX_HEIGHT_CAP = 1600
const HEIGHT_VIEWPORT_RATIO = 1.6
/** 超宽矮图的最小绘制高度（px），避免只剩一条线。 */
const MIN_DIAGRAM_HEIGHT = 140

interface NaturalSize {
  width: number
  height: number
}

let sizingInstalled = false
let escapeCloseInstalled = false
let sizingTimer: ReturnType<typeof setTimeout> | undefined
let sizingObserver: MutationObserver | undefined
let wrapperResizeObserver: ResizeObserver | undefined
const observedWrappers = new WeakSet<Element>()

/**
 * 插件 1.2.3 的 dialog 全屏不处理 Esc；media.css 又把 dialog 铺满视口（点不到 backdrop），
 * 这里补 Esc → 复用工具栏「全屏查看」按钮切回内联，保证键盘也能退出全屏。
 */
function ensureMermaidEscapeClose(): void {
  if (escapeCloseInstalled || typeof document === 'undefined') return
  escapeCloseInstalled = true
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    const dialog = document.querySelector<HTMLElement>(
      '.vp-doc .mermaid-container.dialog-fullscreen-active',
    )
    if (!dialog) return
    const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.controls button'))
    const toggle =
      buttons.find((b) => b.getAttribute('title') === '全屏查看' && b.offsetParent !== null) ??
      buttons.find((b) => b.getAttribute('title') === '全屏查看')
    if (!toggle) return
    event.preventDefault()
    toggle.click()
  })
}

function readNaturalSize(svg: SVGSVGElement): NaturalSize | null {
  const viewBox = svg.viewBox?.baseVal
  if (viewBox && viewBox.width > 0 && viewBox.height > 0) {
    return { width: viewBox.width, height: viewBox.height }
  }
  const attrWidth = Number.parseFloat(svg.getAttribute('width') ?? '')
  const attrHeight = Number.parseFloat(svg.getAttribute('height') ?? '')
  if (
    Number.isFinite(attrWidth) &&
    attrWidth > 0 &&
    Number.isFinite(attrHeight) &&
    attrHeight > 0
  ) {
    return { width: attrWidth, height: attrHeight }
  }
  try {
    const box = svg.getBBox()
    if (box.width > 0 && box.height > 0) return { width: box.width, height: box.height }
  } catch {
    /* getBBox 在隐藏 / 未挂载 SVG 上会抛错，忽略 */
  }
  return null
}

function maxDiagramHeight(): number {
  return Math.max(
    MIN_HEIGHT_CAP,
    Math.min(MAX_HEIGHT_CAP, window.innerHeight * HEIGHT_VIEWPORT_RATIO),
  )
}

/**
 * 按 SVG 自然宽高比给容器写 `--doc-mermaid-w` / `--doc-mermaid-h`（media.css 里消费）。
 * 容器宽 = min(正文宽, 自然宽×1.1)；高 = 宽 / 比例，长图封顶后按比例回算宽度。
 */
function applyMermaidSize(container: HTMLElement): void {
  if (container.closest('.dialog-fullscreen-active')) return
  const svg = container.querySelector<SVGSVGElement>('.mermaid svg')
  if (!svg) return
  const natural = readNaturalSize(svg)
  if (!natural || natural.width <= 0 || natural.height <= 0) return
  const wrapper = container.parentElement
  if (!wrapper) return
  const available = wrapper.clientWidth
  if (available <= 0) return

  const aspect = natural.width / natural.height
  let width = Math.min(available, natural.width * MAX_UPSCALE)
  let height = width / aspect
  const heightCap = maxDiagramHeight()
  if (height > heightCap) {
    height = heightCap
    width = height * aspect
  }
  if (height < MIN_DIAGRAM_HEIGHT) height = MIN_DIAGRAM_HEIGHT

  const nextWidth = `${Math.max(1, Math.round(width))}px`
  const nextHeight = `${Math.max(1, Math.round(height))}px`
  if (container.style.getPropertyValue('--doc-mermaid-w') !== nextWidth) {
    container.style.setProperty('--doc-mermaid-w', nextWidth)
  }
  if (container.style.getPropertyValue('--doc-mermaid-h') !== nextHeight) {
    container.style.setProperty('--doc-mermaid-h', nextHeight)
  }
}

function observeMermaidWrappers(): void {
  if (typeof ResizeObserver === 'undefined') return
  if (!wrapperResizeObserver) {
    wrapperResizeObserver = new ResizeObserver(() => scheduleSizing())
  }
  document.querySelectorAll<HTMLElement>('.vp-doc .mermaid-wrapper').forEach((wrapper) => {
    if (observedWrappers.has(wrapper)) return
    observedWrappers.add(wrapper)
    wrapperResizeObserver?.observe(wrapper)
  })
}

function scheduleSizing(): void {
  if (typeof document === 'undefined') return
  if (sizingTimer) return
  sizingTimer = setTimeout(() => {
    sizingTimer = undefined
    document.querySelectorAll<HTMLElement>('.vp-doc .mermaid-container').forEach((container) => {
      applyMermaidSize(container)
    })
    observeMermaidWrappers()
  }, 100)
}

function ensureMermaidSizing(): void {
  if (sizingInstalled) {
    scheduleSizing()
    return
  }
  sizingInstalled = true

  if (typeof MutationObserver !== 'undefined') {
    sizingObserver = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === 'childList' && mutation.addedNodes.length > 0) {
          scheduleSizing()
          break
        }
      }
    })
    sizingObserver.observe(document.body, { childList: true, subtree: true })
  }

  window.addEventListener('resize', scheduleSizing, { passive: true })
  // 字体加载完 / 首屏布局稳定后再量一次
  if (document.fonts?.ready) {
    void document.fonts.ready.then(() => scheduleSizing())
  }
  window.addEventListener('load', scheduleSizing, { once: true })

  scheduleSizing()
}

let lastTheme: DocMermaidTheme | null = null
let refitTimer: ReturnType<typeof setTimeout> | undefined
let refitCount = 0

/** 检测是否有图表的 svg 越出了自己的绘制区（插件换主题原地重绘后偶发 fit 偏移，左上被裁）。 */
function hasMisalignedMermaid(): boolean {
  const containers = document.querySelectorAll<HTMLElement>(
    '.vp-doc .mermaid-container:not(.dialog-fullscreen-active)',
  )
  for (const container of containers) {
    const wrapper = container.querySelector('.diagram-wrapper')
    const svg = container.querySelector('.mermaid svg')
    if (!wrapper || !svg) continue
    const w = wrapper.getBoundingClientRect()
    const s = svg.getBoundingClientRect()
    if (w.width <= 0 || s.width <= 0) continue
    if (
      s.left < w.left - 3 ||
      s.right > w.right + 3 ||
      s.top < w.top - 3 ||
      s.bottom > w.bottom + 3
    ) {
      return true
    }
  }
  return false
}

/**
 * 换主题原地重绘时，插件第一次 fit 偶发把 svg 算偏（实测暗色后左移 ~50px 被裁）。
 * 只在这种越界出现时，再派发一次 config-updated 让插件按当前几何重新 fit（实测即居中正确）。
 */
function scheduleThemeRefit(theme: DocMermaidTheme, checksLeft = 5): void {
  if (refitTimer) clearTimeout(refitTimer)
  refitTimer = setTimeout(() => {
    refitTimer = undefined
    const containers = document.querySelectorAll<HTMLElement>(
      '.vp-doc .mermaid-container:not(.dialog-fullscreen-active)',
    )
    if (containers.length === 0) return
    const pending = Array.from(containers).some((c) => !c.querySelector('.mermaid svg'))
    if (pending) {
      if (checksLeft > 0) scheduleThemeRefit(theme, checksLeft - 1)
      return
    }
    if (refitCount >= 2 || !hasMisalignedMermaid()) return
    refitCount += 1
    createMermaidRenderer({ theme, static: false })
    scheduleThemeRefit(theme)
  }, 700)
}

/**
 * 初始化 / 更新文档站 Mermaid 渲染（singleton；重复调用只合并 config 并触发重绘）。
 * @param isDark 当前主题；true → mermaid `dark`，false → `forest`（与旧配置一致）
 */
export function initDocMermaid(isDark: boolean): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return

  const theme: DocMermaidTheme = isDark ? 'dark' : 'forest'
  const themeChanged = lastTheme !== null && lastTheme !== theme
  lastTheme = theme

  const renderer = createMermaidRenderer({ theme, static: false })
  // setToolbar 会 dispatch `vitepress-mermaid:toolbar-updated`，已挂载图表也会立刻换工具栏配置。
  renderer.setToolbar(DOC_MERMAID_TOOLBAR)
  ensureMermaidEscapeClose()
  ensureMermaidSizing()

  if (themeChanged) {
    refitCount = 0
    scheduleThemeRefit(theme)
  }
}
