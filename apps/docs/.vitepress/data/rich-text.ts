/**
 * popover 文案里的 `` `inline code` `` 轻量渲染（纯函数，供 WRichText 用）。
 * 只识别反引号包裹的片段并转成 <code> 段；其余一律纯文本，不走 v-html。
 */
export interface RichSegment {
  text: string
  code: boolean
}

export function splitRichText(input: string): readonly RichSegment[] {
  const segments: RichSegment[] = []
  const re = /`([^`\n]+)`/g
  let last = 0
  for (const match of input.matchAll(re)) {
    const start = match.index
    if (start > last) segments.push({ text: input.slice(last, start), code: false })
    segments.push({ text: match[1] ?? '', code: true })
    last = start + match[0].length
  }
  if (last < input.length) segments.push({ text: input.slice(last), code: false })
  return segments
}
