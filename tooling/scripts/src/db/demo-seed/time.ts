/**
 * 时间原语：全部按 Asia/Shanghai（+08:00，无夏令时）表达与渲染。
 * 剧本里的「锚点前 N 天 + 本地 HH:mm」是主表达；`--as-of` 改锚点即可整体平移活动窗口。
 */

export const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

/** 校验并解析 ISO 时间 */
export function parseIso(value: string, label = 'time'): Date {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) throw new TypeError(`${label}: 不是合法 ISO 时间 ${value}`)
  return date
}

/** 统一输出 UTC ISO（PG timestamptz 直接吃） */
export function iso(date: Date): string {
  return date.toISOString()
}

/** 北京时间日历分量（用固定 +08:00 偏移，不依赖运行环境时区） */
export function beijingParts(date: Date): {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  weekday: number
  dateKey: string
} {
  const x = new Date(date.getTime() + BEIJING_OFFSET_MS)
  const year = x.getUTCFullYear()
  const month = x.getUTCMonth() + 1
  const day = x.getUTCDate()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return {
    year,
    month,
    day,
    hour: x.getUTCHours(),
    minute: x.getUTCMinutes(),
    second: x.getUTCSeconds(),
    weekday: x.getUTCDay(),
    dateKey: `${year}-${pad(month)}-${pad(day)}`,
  }
}

/** 'YYYY-MM-DD HH:mm[:ss]' → Date（按北京时间解释；固定日期/入职日用） */
export function cnDateTime(text: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text.trim())
  if (m === null) throw new Error(`cnDateTime: 期望 'YYYY-MM-DD HH:mm[:ss]'，收到 ${text}`)
  const [, y, mo, d, h, mi, s] = m
  return new Date(
    Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h) - 8, Number(mi), Number(s ?? 0)),
  )
}

/** 锚点前 `daysAgo` 天的北京本地 `HH:mm`（可带秒）；`daysAgo` 0 = 锚点当天 */
export function atLocal(anchor: Date, daysAgo: number, hhmm: string, extraSeconds = 0): Date {
  if (!Number.isInteger(daysAgo) || daysAgo < 0) {
    throw new Error(`atLocal: daysAgo 必须是非负整数（收到 ${daysAgo}）`)
  }
  const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(hhmm)
  if (m === null) throw new Error(`atLocal: 期望 HH:mm[:ss]，收到 ${hhmm}`)
  const local = beijingParts(anchor)
  const [, h, mi, s] = m
  return new Date(
    Date.UTC(
      local.year,
      local.month - 1,
      local.day - daysAgo,
      Number(h) - 8,
      Number(mi),
      Number(s ?? 0) + extraSeconds,
    ),
  )
}

/** 锚点前 `minutes` 分钟（秒数取 0） */
export function minutesBefore(anchor: Date, minutes: number): Date {
  return new Date(anchor.getTime() - minutes * 60 * 1000)
}

export function plusSeconds(date: Date, seconds: number): Date {
  return new Date(date.getTime() + seconds * 1000)
}

/** 锚点日前 `dateKey`（YYYY-MM-DD）相距多少天；未来日期返回负数 */
export function daysAgoOf(anchor: Date, dateKey: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey)
  if (m === null) throw new Error(`daysAgoOf: 期望 YYYY-MM-DD，收到 ${dateKey}`)
  const local = beijingParts(anchor)
  const anchorUtc = Date.UTC(local.year, local.month - 1, local.day)
  const targetUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Math.round((anchorUtc - targetUtc) / DAY_MS)
}

/** 北京本地日期 key → 当日 00:00（UTC 表达）用于日聚合/排序 */
export function localDayStart(date: Date): number {
  const p = beijingParts(date)
  return Date.UTC(p.year, p.month - 1, p.day)
}

/** 两日期相差的自然日（北京时区） */
export function localDaysBetween(a: Date, b: Date): number {
  return Math.round((localDayStart(b) - localDayStart(a)) / DAY_MS)
}
