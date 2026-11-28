import type { IconifyJSON } from '@iconify/types'
import { cleanupSVG, importDirectory, parseColors, runSVGO } from '@iconify/tools'

/**
 * Build custom SVG icon object
 * @param {string} customPrefix - Prefix for custom icons
 * @param {string[]} [whiteList] - Optional whitelist of icon names
 * @returns {Promise<IconifyJSON>} IconifyJSON object containing custom icons
 */
export async function buildCustomSvgObject(customPrefix: string, whiteList?: string[]) {
  const iconSet = await importDirectory('.svg', { prefix: customPrefix })

  const icons: Record<string, { body: string }> = {}

  // 用同步版 forEachSync：异步的 forEach 返回 Promise，不 await 会拿到未完成的 icons
  //（当前回调恰好是同步的所以侥幸正确，回调一旦改成 async 就静默丢图标）
  iconSet.forEachSync((name) => {
    if (whiteList && !whiteList.includes(name)) return

    const svg = iconSet.toSVG(name)
    if (!svg) return

    try {
      cleanupSVG(svg)
      parseColors(svg, { defaultColor: 'currentColor' })
      runSVGO(svg)
    } catch {
      iconSet.remove(name)
      return
    }

    const body = svg
      .toMinifiedString()
      .replace(/\s*width\s*=\s*["'][^"']*["']/gi, '')
      .replace(/\s*height\s*=\s*["'][^"']*["']/gi, '')

    icons[name] = { body }
  })

  return {
    prefix: customPrefix,
    icons,
  } as IconifyJSON
}
