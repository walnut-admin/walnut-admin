/**
 * 单标签页 / 浏览器生命周期契约的共用封装。
 *
 * 多脚本各自 `newPage()`、被中断又没 `finally`，会留下旧 dev server 选项卡与 ms-playwright
 * 临时 profile。规则见 `apps/e2e/AGENTS.md`「单标签页与浏览器生命周期」；本文件提供机械封装：
 * 关多余页、复用唯一页、失败也回收 page/context/browser。调用方先用 `chromium.launch()` 拿到
 * 自己的 browser 再传进来，**不要** `connectOverCDP` 到用户个人 Chrome。
 * 例外：fixtures 的 `authedContext` 为 sessionKey 保留 holder + 当前用例 2 页，由 context 回收。
 */
import type { Browser, BrowserContext, Page } from '@playwright/test'

/** `withSinglePage` 回调拿到的会话：唯一页 + 所属 context。 */
export interface SinglePageSession {
  page: Page
  context: BrowserContext
  /** 进入回调前被关掉的多余页面数（0 = 本来就只有一页）。 */
  closedExtraPages: number
}

/** `ensureSinglePage` 的结果：`created=true` 表示原来没有可用页、由本函数新建。 */
export interface EnsureSinglePageResult {
  page: Page
  created: boolean
  closedExtraPages: number
}

function isOpen(page: Page): boolean {
  try {
    return !page.isClosed()
  } catch {
    return false
  }
}

/**
 * 关闭 context 里除 `keep` 之外的页面（省略 = 全关），返回实际关闭页数。
 * 单个关闭失败只告警不抛（清理不能盖掉真正的断言错误）；已关闭页跳过，重复调用幂等。
 */
export async function closeExtraPages(
  context: BrowserContext,
  keep?: Page | readonly Page[],
): Promise<number> {
  const kept: readonly Page[] = keep === undefined ? [] : Array.isArray(keep) ? keep : [keep]
  let closed = 0

  for (const page of context.pages()) {
    if (kept.includes(page) || !isOpen(page)) {
      continue
    }
    try {
      await page.close()
      closed += 1
    } catch (error) {
      console.warn(
        `[e2e/single-page] 关闭多余页面失败：${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  return closed
}

/**
 * 保证 context 里只有一个可用页并返回：优先 `options.keep` → 第一张未关闭页 → 新建。
 * 其余页全部关闭；已有页复用而不每步 `newPage()`，避免反复验证累积选项卡。
 */
export async function ensureSinglePage(
  context: BrowserContext,
  options: { keep?: Page } = {},
): Promise<EnsureSinglePageResult> {
  const pages = context.pages()
  const keep =
    options.keep !== undefined && pages.includes(options.keep) && isOpen(options.keep)
      ? options.keep
      : pages.find(isOpen)

  if (keep !== undefined) {
    const closedExtraPages = await closeExtraPages(context, keep)
    return { page: keep, created: false, closedExtraPages }
  }

  const page = await context.newPage()
  return { page, created: true, closedExtraPages: 0 }
}

/**
 * 单页脚本 / 单阶段的完整生命周期：openContext → 唯一页 → 回调 → finally 按
 * page → context → browser 收尾（失败也收尾；browser 默认一并关闭）。
 * 多阶段复用一个 browser 时传 `{ closeBrowser: false }`，由最外层 finally 关闭。
 */
export async function withSinglePage<T>(
  browser: Browser,
  openContext: (browser: Browser) => Promise<BrowserContext>,
  run: (session: SinglePageSession) => Promise<T>,
  options: { keep?: Page; closeBrowser?: boolean } = {},
): Promise<T> {
  const closeBrowser = options.closeBrowser ?? true
  let context: BrowserContext | undefined
  let page: Page | undefined

  try {
    context = await openContext(browser)
    const single = await ensureSinglePage(context, { keep: options.keep })
    page = single.page
    return await run({ page, context, closedExtraPages: single.closedExtraPages })
  } finally {
    // 顺序：先 page → 再 context → 最后 browser；每一步都容忍「已经关了」，确保后一步仍执行。
    if (page !== undefined && isOpen(page)) {
      await page.close().catch(() => {})
    }
    if (context !== undefined) {
      await context.close().catch(() => {})
    }
    if (closeBrowser) {
      await browser.close().catch(() => {})
    }
  }
}
