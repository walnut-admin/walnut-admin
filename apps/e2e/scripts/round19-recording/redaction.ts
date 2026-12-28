import type { BrowserContext } from '@playwright/test'

/**
 * Round19 录制专用脱敏（仅注入录制 context，不改产品代码）：
 * TOTP/二次验证码输入框圆点；设备抽屉/卡片/会话弹层/表格叶子节点按内容模式模糊
 * 完整 deviceId、IP、硬件/位置值，pre/code JSON 整块模糊（不模糊容器本身）。
 */
export async function installRecordingRedaction(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const css = [
      '[data-testid="mfa-code-input"],[data-testid="verify-auth-code"] input{-webkit-text-security:disc !important;letter-spacing:.28em !important}',
      '[data-video-mask="1"]{filter:blur(7px) !important;-webkit-filter:blur(7px) !important}',
    ].join('\n')
    const addStyle = () => {
      if (document.querySelector('style[data-video-redact]')) return
      const style = document.createElement('style')
      style.setAttribute('data-video-redact', '1')
      style.textContent = css
      ;(document.head ?? document.documentElement).appendChild(style)
    }
    if (document.head) addStyle()
    else document.addEventListener('DOMContentLoaded', addStyle, { once: true })

    /** 叶子级敏感：完整设备编号 / IP / 卡片摘要里的硬件与位置值。 */
    const leafPatterns = [
      /^d1_[0-9a-f]{32}$/,
      /(?:\d{1,3}\.){3}\d{1,3}/,
      /::ffff:/,
      /^ID: [0-9a-f]{8}$/,
      /CPU 总核心数|内存信息|网络类型|屏幕分辨率|LOCAL LOCAL LOCAL/,
      /^GB$/,
      /^\d+×\d+$/,
      /^(?:4G|5G|WiFi)$/,
    ]
    const scope = [
      '.w-drawer',
      '.w-card',
      '.w-modal',
      '.w-dialog',
      '.n-modal',
      '.n-card',
      '.n-list',
      '.n-data-table',
      'table',
    ].join(', ')
    const mask = () => {
      // JSON 视图（设备 / 硬件 / 位置 / 屏幕参数）按代码块整块模糊。
      // 注意：scope 是逗号列表，必须用 :is() 包裹后再拼后代，否则 `*` / `pre` 只作用于最后一个选择器。
      const scoped = `:is(${scope})`
      for (const el of document.querySelectorAll(`${scoped} pre, ${scoped} code`)) {
        if ((el.textContent ?? '').trim().length > 2) el.setAttribute('data-video-mask', '1')
      }
      // 仅叶子节点（无任何元素后代、非容器本身）才允许按文本内容模糊。
      for (const el of document.querySelectorAll(`${scoped} *`)) {
        if (el.children.length > 0 || el.querySelector('*') !== null) continue
        const text = (el.textContent ?? '').trim()
        if (text === '' || text.length > 200) continue
        if (leafPatterns.some((re) => re.test(text))) el.setAttribute('data-video-mask', '1')
      }
    }
    setInterval(mask, 300)
    if (document.readyState === 'loading')
      document.addEventListener('DOMContentLoaded', mask, { once: true })
    else mask()
  })
}
