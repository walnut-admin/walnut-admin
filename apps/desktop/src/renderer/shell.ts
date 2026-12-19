import type { DesktopApi } from '../preload/index'
import { buildLoopbackStatusView } from './status-view'

/**
 * 兜底壳页的脚本（`index.html` 在 loopback 起不来时加载）。
 *
 * 独立成 `.ts` 的原因：内联 `<script>` 既不在 ESLint 的 lint 面、也不进 `types:check`
 * （没有 HTML 插件）。抽出来后随 src 下的 TS 文件一起受检；页面本身只是静态占位，
 * 真正的站点是 loopback 承载的 `apps/admin/dist`。
 */

declare global {
  interface Window {
    /** preload 通过 contextBridge 暴露的壳 API（见 `src/preload/index.ts`）。 */
    desktop?: DesktopApi
  }
}

const versionEl = document.querySelector('#shell-version')
const apiEl = document.querySelector('#shell-api')
const loopbackSectionEl = document.querySelector<HTMLElement>('#loopback-section')
const loopbackStatusEl = document.querySelector<HTMLElement>('#loopback-status')

/** 把 loopback 诊断快照写入兜底页（只用 textContent，不拼 HTML）。 */
function renderLoopbackStatus(status: Awaited<ReturnType<DesktopApi['getLoopbackStatus']>>): void {
  if (!loopbackStatusEl || !loopbackSectionEl) return

  loopbackStatusEl.replaceChildren()
  for (const item of buildLoopbackStatusView(status)) {
    const dt = document.createElement('dt')
    dt.textContent = item.label
    const dd = document.createElement('dd')
    dd.dataset.statusId = item.id
    dd.textContent = item.value
    loopbackStatusEl.append(dt, dd)
  }
  loopbackSectionEl.hidden = false
}

/** 读壳版本 / loopback 状态并写回占位文本；不在 Electron（无 preload）时给出可读提示。 */
async function reportShellInfo(): Promise<void> {
  const desktop = window.desktop
  if (!desktop?.getVersion) {
    if (apiEl) apiEl.textContent = '壳 API：未检测到（不在 Electron 中运行）'
    return
  }

  try {
    const version = await desktop.getVersion()
    if (versionEl) versionEl.textContent = `壳版本：${version}`
    if (apiEl) apiEl.textContent = '壳 API：desktop.getVersion 可用'
    console.log('[renderer] desktop.getVersion ->', version)
  } catch (error) {
    if (apiEl) apiEl.textContent = `壳 API：调用失败（${String(error)}）`
    console.error('[renderer] desktop.getVersion 调用失败', error)
  }

  if (typeof desktop.getLoopbackStatus !== 'function') {
    if (apiEl) apiEl.textContent = '壳 API：desktop.getLoopbackStatus 不可用（旧版 preload）'
    return
  }

  try {
    const status = await desktop.getLoopbackStatus()
    renderLoopbackStatus(status)
    console.log(`[renderer] loopback ${status.mode} reason=${status.degradedReason}`)
  } catch (error) {
    if (apiEl) apiEl.textContent = `壳 API：loopback 状态读取失败（${String(error)}）`
    console.error('[renderer] desktop.getLoopbackStatus 调用失败', error)
  }
}

void reportShellInfo()
