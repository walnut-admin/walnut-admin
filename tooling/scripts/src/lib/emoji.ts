/**
 * emoji 判定与剔除 —— 给"注释里不许有 emoji"这条**跨文件类型**的门禁用。
 *
 * ## 与 ESLint 那条规则的关系（刻意的重复，说明白免得下次有人来"合并"）
 *
 * `tooling/eslint-config/comment-rules.ts` 里有一条本地规则 `walnut-comment/no-emoji`，
 * 它管的是 **ESLint 能 lint 的文件**（各包的 ts/vue/json/yaml…）。但 `.github/workflows/*.yml`、
 * `.gitignore`、`cliff.toml`、`deploy/nginx/*.conf`、`lefthook.yml` 这些**不在 ESLint 覆盖面里**
 * —— 实测就是这么漏掉 20 处的。
 */
import { EMOJI_RANGES } from './emoji-ranges.ts'

/** 单个 emoji 字符（含变体选择符 / 零宽连接符） */
export const EMOJI_CHAR = new RegExp(`[${EMOJI_RANGES}]`, 'u')

/** 一段连续的 emoji（含紧跟的一个空格），用于剔除 */
export const EMOJI_RUN = new RegExp(`[${EMOJI_RANGES}]+ ?`, 'gu')

/** 豁免：版权 / 注册商标 / 商标 —— 不是 emoji 语义，且在终端里显示正常 */
const NOT_EMOJI = /^[\u00A9\u00AE\u2122\s]+$/u

export interface EmojiHit {
  /** 行号（从 1 开始） */
  line: number
  /** 命中的字符（去重后最多 3 个） */
  chars: string
}

/** 找出一段文本里所有 emoji（按行报告；纯排版符号不算） */
export function findEmoji(text: string): EmojiHit[] {
  const hits: EmojiHit[] = []
  text.split(/\r?\n/).forEach((line, index) => {
    const matched = [...line.matchAll(EMOJI_RUN)].map((m) => m[0]).filter((m) => !NOT_EMOJI.test(m))
    if (matched.length > 0)
      hits.push({
        line: index + 1,
        chars: [...new Set(matched.map((m) => m.trim()))].slice(0, 3).join(' '),
      })
  })
  return hits
}

/**
 * 剔除一段文本里的 emoji（含相邻的一个空格，免得留下双空格）。
 *
 * 与 ESLint 那条规则的 fixer 同口径：优先吃掉**尾随**空格；emoji 在行尾时改吃**前导**空格。
 */
export function stripEmoji(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      let out = ''
      let last = 0
      for (const m of line.matchAll(EMOJI_RUN)) {
        if (NOT_EMOJI.test(m[0])) continue
        const start = m.index ?? 0
        const from = m[0].endsWith(' ') || line[start - 1] !== ' ' ? start : start - 1
        out += line.slice(last, from)
        last = start + m[0].length
      }
      return out + line.slice(last)
    })
    .join('\n')
}
